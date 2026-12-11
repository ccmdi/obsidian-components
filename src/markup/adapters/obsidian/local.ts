import { App, TFile, TFolder } from 'obsidian';
import { same } from '../../kernel/cell';
import { Resource } from '../../kernel/resources';

export interface NoteContext {
    path: string;
}
export interface VaultFile {
    path: string;
    name: string;
    basename: string;
    extension: string;
}
/** What a vault path names: a file, or a folder with the files directly in it in name order. */
export type VaultEntry = ({ kind: 'file' } & VaultFile) | { kind: 'folder'; path: string; files: VaultFile[] };

const vaultFile = (file: TFile): VaultFile => ({
    path: file.path,
    name: file.name,
    basename: file.basename,
    extension: file.extension,
});

/** A vault path as data, null when it names nothing; published again when a file is created, deleted or renamed there. */
export function vaultEntry(app: App): Resource<{ path: string }, VaultEntry | null> {
    const entry = (path: string): VaultEntry | null => {
        const found = app.vault.getAbstractFileByPath(path);
        if (found instanceof TFile) return { kind: 'file', ...vaultFile(found) };
        if (!(found instanceof TFolder)) return null;
        const files = found.children
            .filter((child): child is TFile => child instanceof TFile)
            .sort((a, b) => a.name.localeCompare(b.name));
        return { kind: 'folder', path: found.path, files: files.map(vaultFile) };
    };
    return {
        key: input => input.path,
        equal: same,
        open({ path }, sink, lifetime) {
            if (typeof path !== 'string') throw new Error('entry requires a vault path');
            const publish = () => sink.ready(entry(path));
            for (const event of ['create', 'delete', 'rename'] as const) {
                const ref = app.vault.on(event as 'create', publish);
                lifetime.own(() => app.vault.offref(ref));
            }
            publish();
        },
    };
}

export function noteContext(app: App): Resource<{ path: string }, NoteContext> {
    return {
        key: input => input.path,
        equal: (a, b) => a.path === b.path,
        open(input, sink, lifetime) {
            let path = input.path;
            sink.ready({ path });
            const rename = app.vault.on('rename', (file, old) => {
                if (old === path) {
                    path = file.path;
                    sink.ready({ path });
                }
            });
            lifetime.own(() => app.vault.offref(rename));
        },
    };
}

/** The note the user last made active, as a sidebar follows it: null until there is one, kept while a view without a note is active, and followed through a rename. */
export function activeNote(app: App): Resource<void, { path: string | null }> {
    return {
        key: () => '',
        equal: (a, b) => a.path === b.path,
        open(_input, sink, lifetime) {
            let path = app.workspace.getActiveFile()?.path ?? null;
            const follow = (next: string) => {
                if (next !== path) {
                    path = next;
                    sink.ready({ path });
                }
            };
            const refs = [
                app.workspace.on('active-leaf-change', () => {
                    const file = app.workspace.getActiveFile();
                    if (file) follow(file.path);
                }),
                app.workspace.on('file-open', file => {
                    if (file) follow(file.path);
                }),
                app.vault.on('rename', (file, old) => {
                    if (old === path) follow(file.path);
                }),
            ];
            lifetime.own(() => {
                app.workspace.offref(refs[0]);
                app.workspace.offref(refs[1]);
                app.vault.offref(refs[2]);
            });
            sink.ready({ path });
        },
    };
}

/** An element's layout width in whole pixels, 0 while it is not laid out; published again whenever it resizes. */
export function elementWidth(): Resource<{ element: HTMLElement }, number> {
    const ids = new WeakMap<HTMLElement, string>();
    let count = 0;
    return {
        key: ({ element }) => {
            let id = ids.get(element);
            if (!id) ids.set(element, (id = String(++count)));
            return id;
        },
        open({ element }, sink, lifetime) {
            const observer = new (element.ownerDocument.defaultView ?? window).ResizeObserver(() =>
                sink.ready(element.offsetWidth),
            );
            observer.observe(element);
            lifetime.own(() => observer.disconnect());
            sink.ready(element.offsetWidth);
        },
    };
}

export const clock: Resource<{ interval: number }, number> = {
    key: input => String(input.interval),
    open(input, sink, lifetime) {
        if (!Number.isFinite(input.interval) || input.interval < 1) throw new Error('Clock interval must be positive');
        let timer: number;
        // Boundaries align to local wall time, so a day interval ticks at local midnight.
        const tick = () => {
            const now = Date.now(),
                offset = new Date(now).getTimezoneOffset() * 60000,
                phase = (now - offset) % input.interval;
            sink.ready(now - phase);
            timer = window.setTimeout(tick, input.interval - phase);
        };
        lifetime.own(() => window.clearTimeout(timer));
        tick();
    },
};
