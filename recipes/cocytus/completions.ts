import type { App, TFile } from 'obsidian';
import { queryEntries, trackAppFeeds } from '../../src/markup/adapters/obsidian/bases';
import { same } from '../../src/markup/kernel/cell';
import type { Lifetime } from '../../src/markup/kernel/lifetime';
import { Publication, type Resource, type Sink } from '../../src/markup/kernel/resources';
import { TaskMark, taskMark } from '../../src/markup/standard/tasks';

/** A note version as Cocytus records it. */
export interface Version {
    path: string;
    time: number;
    read(): Promise<string>;
    previous(): Promise<string | null>;
}

/** The note history the Cocytus plugin records. */
export interface History {
    changes(from: number, to: number): Promise<Version[]>;
    onChange(callback: () => void): () => void;
}

export interface Window {
    start: number;
    end: number;
    query: string;
}
export interface NoteCompletions {
    path: string;
    tasks: string[];
}

/** A note's texts in the order written, null where it did not exist. */
type Texts = (string | null)[];

const TASK = /^\s*[-*+] \[(.)\] (.+?)\s*$/;

function marks(text: string): Map<string, TaskMark> {
    const found = new Map<string, TaskMark>();
    for (const line of text.split('\n')) {
        const task = TASK.exec(line);
        if (task) found.set(task[2], taskMark(task[1]));
    }
    return found;
}

/** Whether a task now ticked counts as ticked in this window, given its mark in the version before: undefined when it was not there. */
const ticks = (before: TaskMark | undefined): boolean => before === 'open' || before === undefined;

/**
 * The tasks a note's versions tick, in the order first ticked: `versions` starts with the text before the first of them, null when the note did not exist.
 * A task unticked in a later version no longer counts.
 */
export function ticked(versions: Texts): string[] {
    const done = new Set<string>();
    let was = marks(versions[0] ?? '');
    for (const version of versions.slice(1)) {
        const now = marks(version ?? '');
        for (const [task, mark] of now) {
            const before = was.get(task);
            if (mark === 'done' && ticks(before)) done.add(task);
            else if (mark !== 'done' && before === 'done') done.delete(task);
        }
        was = now;
    }
    return [...done];
}

/** Cocytus's recorded history, when it is installed. */
function installedHistory(app: App): History | null {
    const plugins = (app as unknown as { plugins: { plugins: Record<string, { api?: History }> } }).plugins.plugins;
    return plugins.cocytus?.api ?? null;
}

const holdsNow = (window: Window) => window.start <= Date.now() && Date.now() < window.end;

/**
 * Each counted note's recorded versions that a window's answer starts from, notes in the order first changed within the window:
 * the version before its first change within the window, then each of those changes. While the window holds now every counted note is here,
 * one unchanged within the window with its last version before it, null when it has none.
 */
async function recorded(history: History, notes: TFile[], window: Window): Promise<Map<string, Texts>> {
    const counted = new Set(notes.map(note => note.path)),
        within = new Map<string, Version[]>(),
        last = new Map<string, Version>();
    for (const change of await history.changes(0, window.end)) {
        if (!counted.has(change.path)) continue;
        if (change.time < window.start) {
            last.set(change.path, change);
            continue;
        }
        const changes = within.get(change.path);
        if (changes) changes.push(change);
        else within.set(change.path, [change]);
    }
    const unchanged = holdsNow(window) ? notes.filter(note => !within.has(note.path)) : [];
    return new Map(
        await Promise.all([
            ...[...within].map(async ([path, changes]): Promise<[string, Texts]> => [
                path,
                await Promise.all([changes[0].previous(), ...changes.map(change => change.read())]),
            ]),
            ...unchanged.map(async (note): Promise<[string, Texts]> => [
                note.path,
                [(await last.get(note.path)?.read()) ?? null],
            ]),
        ]),
    );
}

/**
 * Answers a window from `history`: recorded again when the history records a change or the notes the query counts change, and answered again,
 * while the window holds now, when a counted note changes.
 */
function follow(app: App, history: History, window: Window, sink: Sink<NoteCompletions[]>, lifetime: Lifetime): void {
    const publication = new Publication(lifetime, sink);
    const tracked = trackAppFeeds(app, feed => {
        lifetime.own(
            feed.subscribe(() => {
                count().catch(fail);
            }),
        );
    });
    let notes = new Map<string, TFile>(),
        versions = Promise.resolve(new Map<string, Texts>());
    const answer = async (): Promise<NoteCompletions[]> => {
        const live = holdsNow(window),
            held = await versions;
        const found = await Promise.all(
            [...held].map(async ([path, before]) => ({
                path,
                tasks: ticked(live ? [...before, await app.vault.cachedRead(notes.get(path)!)] : before),
            })),
        );
        return found.filter(note => note.tasks.length > 0);
    };
    function fail(error: unknown) {
        if (!lifetime.disposed) sink.fail(error);
    }
    function publish() {
        publication.read(answer);
    }
    function record() {
        versions = recorded(history, [...notes.values()], window);
        publish();
    }
    async function count() {
        const entries = await queryEntries(tracked, window.query),
            before = notes;
        notes = new Map(entries.map(entry => [entry.file.path, entry.file]));
        if (notes.size !== before.size || [...notes.keys()].some(path => !before.has(path))) record();
        else publish();
    }
    const changed = app.metadataCache.on('changed', file => {
        if (notes.has(file.path) && holdsNow(window)) publish();
    });
    lifetime.own(() => app.metadataCache.offref(changed));
    lifetime.own(history.onChange(record));
    count().catch(fail);
}

/**
 * The tasks ticked within [start, end) in each note a query matches, notes in the order first changed: from the history Cocytus records and, while the window holds now,
 * from each note as it is now against its last recorded version. None without Cocytus, which leaves a tick today nothing to be told from an older one by, or over a window holding no time.
 */
export const completions = (app: App): Resource<Window, NoteCompletions[]> => ({
    key: input => JSON.stringify([input.start, input.end, input.query]),
    equal: same,
    kept: true,
    open(input, sink, lifetime) {
        if (typeof input.query !== 'string') throw new Error('completions requires a query');
        const history = installedHistory(app);
        if (!history || !(input.start < input.end)) sink.ready([]);
        else follow(app, history, input, sink, lifetime);
    },
});
