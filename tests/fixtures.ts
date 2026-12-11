import { TFile } from './mocks/obsidian';
import { noteRow } from '../src/markup/adapters/obsidian/rows';

export const records = (columns: string[], rows: unknown[][]) =>
    rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index]])));

export function sampleRows(
    notes: { name: string; mtime: number; fm: Record<string, unknown>; base?: Record<string, unknown> }[],
    options: { read: Set<string>; folder?: string; observed?(name: string): void },
) {
    return notes.map(note => {
        const file = Object.assign(new TFile(), {
            path: `${options.folder ?? ''}${note.name}.md`,
            basename: note.name,
            stat: { ctime: 0, mtime: note.mtime, size: 0 },
        });
        return noteRow(
            {
                metadataCache: {
                    getFileCache: () => {
                        options.observed?.(note.name);
                        return { frontmatter: note.fm };
                    },
                },
            } as any,
            { file: file as any, value: id => note.base?.[id] ?? null },
            options.read,
        );
    });
}

export class Events extends Map<string, Set<(...args: any[]) => void>> {
    on = (event: string, listener: (...args: any[]) => void) => {
        if (!this.has(event)) this.set(event, new Set());
        this.get(event)!.add(listener);
        return { event, listener };
    };
    offref = (ref: { event: string; listener: (...args: any[]) => void }) => this.get(ref.event)?.delete(ref.listener);
    emit = (event: string, ...args: unknown[]) => this.get(event)?.forEach(listener => listener(...args));
}

export function notes(initial: Record<string, Record<string, unknown>>, beforeWrite?: () => Promise<void>) {
    const files = new Map<string, TFile>(),
        frontmatter = new Map<TFile, Record<string, unknown>>(),
        listeners = new Set<(file: TFile) => void>();
    for (const [path, values] of Object.entries(initial)) {
        const file = Object.assign(new TFile(), { path });
        files.set(path, file);
        frontmatter.set(file, values);
    }
    const write = (file: TFile, values: Record<string, unknown>) => {
        frontmatter.set(file, values);
        listeners.forEach(notify => notify(file));
    };
    const app: any = {
        vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
        metadataCache: {
            getFileCache: (file: TFile) => ({ frontmatter: frontmatter.get(file) }),
            on: (_event: string, notify: (file: TFile) => void) => (listeners.add(notify), notify),
            offref: (notify: (file: TFile) => void) => listeners.delete(notify),
        },
        fileManager: {
            processFrontMatter: async (file: TFile, edit: (values: Record<string, unknown>) => void) => {
                const values = JSON.parse(JSON.stringify(frontmatter.get(file)));
                edit(values);
                if (beforeWrite) await beforeWrite();
                write(file, values);
            },
        },
    };
    return {
        app,
        listeners,
        values: (path: string) => frontmatter.get(files.get(path)!)!,
        set: (path: string, values: Record<string, unknown>) => write(files.get(path)!, values),
    };
}

export function vaultStorage() {
    const stored = new Map<string, string>();
    const app: any = {
        loadLocalStorage: (key: string) => (stored.has(key) ? JSON.parse(stored.get(key)!) : null),
        saveLocalStorage: (key: string, value: unknown) => {
            if (value === null) stored.delete(key);
            else stored.set(key, JSON.stringify(value));
        },
    };
    return { app, stored };
}

export function baseQueries(options: {
    base: TFile;
    matches(query: string): TFile[];
    cache?(file: TFile): unknown;
    read?(file: TFile): Promise<string>;
    views?: string[];
}) {
    const changed = new Set<(file: TFile) => void>(),
        controllers: any[] = [],
        views = options.views ?? [];
    const app: any = {
        vault: {
            getFiles: () => [options.base],
            getAbstractFileByPath: (path: string) => (path === options.base.path ? options.base : null),
            ...(options.read ? { cachedRead: options.read } : {}),
        },
        metadataCache: {
            getFileCache: options.cache ?? (() => ({})),
            getFirstLinkpathDest: () => null,
            on: (_event: string, notify: (file: TFile) => void) => (changed.add(notify), notify),
            offref: (notify: (file: TFile) => void) => changed.delete(notify),
        },
        embedRegistry: {
            embedByExtension: {
                base: () => {
                    const controller: any = {
                        results: new Map(),
                        view: views[0],
                        query: {
                            file: options.base,
                            views: views.map(name => ({ name, type: 'table' })),
                            constructor: {
                                fromString: (yaml: string) => ({ filter: /- (.*)/.exec(yaml)![1], views: [] }),
                            },
                        },
                        setQuery(query: unknown) {
                            this.query = query;
                        },
                        selectView(view: string) {
                            this.view = view;
                        },
                        updateCurrentFile() {},
                        getQueryViewNames: () => views,
                        update() {
                            this.results = new Map(
                                options
                                    .matches(this.query.filter ?? `view:${this.view}`)
                                    .map(file => [file, { getValue: () => null }]),
                            );
                            this.requestNotifyView();
                        },
                        requestNotifyView() {},
                    };
                    controllers.push(controller);
                    return { load() {}, unload() {}, loadFile: async () => {}, controller };
                },
            },
        },
    };
    return { app, changed, controllers };
}
