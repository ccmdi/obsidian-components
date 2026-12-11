import { App, TFile } from 'obsidian';
import { queryEntries, trackAppFeeds } from './bases';
import { same } from '../../kernel/cell';
import { Publication, Resource } from '../../kernel/resources';
import { noteTime } from '../../standard/reminders';
import { sectionText } from '../../standard/sections';
import { Task, tasks, tickTask } from '../../standard/tasks';
import { Command } from '../../view/registry';
import { noteFile } from './properties';
import { noteRow, plainRow } from './rows';

/** What a note's body answers, read from its text and metadata and read again whenever the note changes. */
function bodyRead<I extends { path: string }, T>(
    app: App,
    key: (input: I) => string,
    answer: (input: I, text: string, file: TFile) => T,
): Resource<I, T> {
    return {
        key,
        equal: same,
        kept: true,
        open(input, sink, lifetime) {
            const file = noteFile(app, input.path),
                publication = new Publication(lifetime, sink);
            const publish = () =>
                publication.read(
                    () => app.vault.cachedRead(file),
                    text => answer(input, text, file),
                );
            const ref = app.metadataCache.on('changed', changed => {
                if (changed === file) publish();
            });
            lifetime.own(() => app.metadataCache.offref(ref));
            publish();
        },
    };
}

/** The open and ticked tasks of a note, within the section a heading line names, or the whole note without one. */
export const noteTasks = (app: App): Resource<{ path: string; section?: string }, Task[]> =>
    bodyRead(
        app,
        input => JSON.stringify([input.path, input.section ?? '']),
        (input, text) => tasks(text, input.section ?? ''),
    );

/** The notes a query matches with the tasks of each, within a section or the whole note. */
export function taskNotes(
    app: App,
): Resource<{ query: string; section?: string; newest?: number }, Record<string, unknown>[]> {
    return {
        key: input => JSON.stringify([input.query, input.section ?? '', input.newest ?? null]),
        equal: same,
        kept: { plain: rows => rows.map(plainRow), revive: records => records as Record<string, unknown>[] },
        open(input, sink, lifetime) {
            if (typeof input.query !== 'string' || !input.query.trim()) throw new Error('taskNotes requires a query');
            if (input.newest !== undefined && !(Number.isInteger(input.newest) && input.newest > 0))
                throw new Error('taskNotes newest requires a positive whole number');
            const read = new Set<string>(),
                section = input.section ?? '';
            const publication = new Publication(lifetime, sink);
            const answer = async () => {
                const entries = (await queryEntries(tracked, input.query))
                    .sort(
                        (a, b) =>
                            noteTime(b.file.basename, b.file.stat.mtime) - noteTime(a.file.basename, a.file.stat.mtime),
                    )
                    .slice(0, input.newest);
                const bodies = await Promise.all(entries.map(entry => app.vault.cachedRead(entry.file)));
                return entries.map((entry, at) => noteRow(app, entry, read, { tasks: tasks(bodies[at], section) }));
            };
            const publish = () => publication.read(answer);
            const tracked = trackAppFeeds(app, feed => {
                lifetime.own(feed.subscribe(publish));
            });
            publish();
        },
    };
}

/** The whole text of a note. */
export const noteBody = (app: App): Resource<{ path: string }, string> =>
    bodyRead(
        app,
        input => input.path,
        (_input, text) => text,
    );

/** The text under a heading of a note, the heading given as `# text`; null when it is missing or empty. */
export const noteSection = (app: App): Resource<{ path: string; heading: string }, string | null> =>
    bodyRead(
        app,
        input => JSON.stringify([input.path, input.heading]),
        (input, text, file) =>
            sectionText(
                text,
                (app.metadataCache.getFileCache(file)?.headings ?? []).map(h => ({
                    level: h.level,
                    heading: h.heading,
                    line: h.position.start.line,
                })),
                input.heading,
            ),
    );

/** A note link as a note embed reads `Note#Heading`: the note it names, null when none; the heading after a `#` past the start, null when none or blank; and that heading's line, `#` marks included. */
export interface NoteLink {
    name: string;
    path: string | null;
    basename: string | null;
    heading: string | null;
    headingLine: string | null;
}

/** The note a name gives: the note at it as a path, then at it with `.md`, then the first note of that basename or path. */
function namedNote(app: App, name: string): TFile | null {
    const at = (path: string) => {
        const found = app.vault.getAbstractFileByPath(path);
        return found instanceof TFile ? found : null;
    };
    return (
        at(name) ??
        at(name.endsWith('.md') ? name : `${name}.md`) ??
        app.vault.getMarkdownFiles().find(file => file.basename === name || file.path === name) ??
        null
    );
}

/** A target as a note link, the line its heading has at its first heading of that text; answered again when a note is created, deleted or renamed, or the note's metadata changes. */
export function noteLink(app: App): Resource<{ target: string }, NoteLink> {
    return {
        key: input => input.target,
        equal: same,
        open({ target }, sink, lifetime) {
            if (typeof target !== 'string') throw new Error('noteLink requires a target');
            const hash = target.indexOf('#'),
                name = hash > 0 ? target.slice(0, hash).trim() : target,
                heading = hash > 0 ? target.slice(hash + 1).trim() || null : null;
            let file: TFile | null = null;
            const publish = () => {
                file = namedNote(app, name);
                const found =
                    file && heading !== null
                        ? app.metadataCache.getFileCache(file)?.headings?.find(h => h.heading === heading)
                        : undefined;
                sink.ready({
                    name,
                    path: file?.path ?? null,
                    basename: file?.basename ?? null,
                    heading,
                    headingLine: found ? `${'#'.repeat(found.level)} ${found.heading}` : null,
                });
            };
            for (const event of ['create', 'delete', 'rename'] as const) {
                const ref = app.vault.on(event as 'create', publish);
                lifetime.own(() => app.vault.offref(ref));
            }
            const changed = app.metadataCache.on('changed', note => {
                if (note === file) publish();
            });
            lifetime.own(() => app.metadataCache.offref(changed));
            publish();
        },
    };
}

/** The notes the note embeds around an element show, innermost first. */
export function embedTargets(element: Element): string[] {
    const targets: string[] = [];
    for (let at = element.parentNode as Element | null; at; at = at.parentNode as Element | null)
        if (at.classList?.contains('note-embed-container')) targets.push(at.getAttribute('data-embed-target') ?? '');
    return targets;
}

/**
 * Ticks the first open task of a text within the section of a note it was read from, as `tasks` reads them: true once it is written,
 * false when the note is gone or the section holds no such task.
 */
export const tick =
    (app: App): Command =>
    async ({ path, section, text }) => {
        if (
            typeof path !== 'string' ||
            typeof text !== 'string' ||
            (section !== undefined && typeof section !== 'string')
        )
            throw new Error('tick requires a note path, a task text and an optional section');
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return false;
        let written = false;
        await app.vault.process(file, content => {
            const next = tickTask(content, section ?? '', text);
            written = next !== null;
            return next ?? content;
        });
        return written;
    };
