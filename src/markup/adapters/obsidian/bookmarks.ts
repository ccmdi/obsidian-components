import { App, EventRef, TFile } from 'obsidian';
import { useNavigation } from './navigation';
import { same } from '../../kernel/cell';
import { Resource } from '../../kernel/resources';
import { pure } from '../../pure';
import { Command } from '../../view/registry';

/** A bookmark as plain data: a group holds `items`, a file or folder has a `path`, a search a `query`, a link a `url`. */
export interface Bookmark {
    type: string;
    title?: string;
    path?: string;
    subpath?: string;
    query?: string;
    url?: string;
    items?: Bookmark[];
}
interface BookmarksInstance {
    items: Bookmark[];
    on(name: 'changed', callback: () => void): EventRef;
    offref(ref: EventRef): void;
}

const fields = ['title', 'path', 'subpath', 'query', 'url'] as const;
const plain = (item: Bookmark): Bookmark => {
    const record: Bookmark = { type: item.type };
    for (const field of fields) if (item[field] !== undefined) record[field] = item[field];
    if (item.items) record.items = item.items.map(plain);
    return record;
};

/** The core Bookmarks plugin's items, published again whenever they change; null while the plugin is not enabled. */
export function bookmarks(app: App): Resource<Record<string, never>, Bookmark[] | null> {
    return {
        key: () => '',
        equal: same,
        kept: true,
        open(_input, sink, lifetime) {
            const plugin = app.internalPlugins.getPluginById('bookmarks'),
                instance = plugin?.enabled ? (plugin.instance as BookmarksInstance | null) : null;
            if (!instance) return sink.ready(null);
            const publish = () => sink.ready(instance.items.map(plain));
            const ref = instance.on('changed', publish);
            lifetime.own(() => instance.offref(ref));
            publish();
        },
    };
}

/** Opens what a bookmark names: a file, a folder's note of the same name, a search, the graph or a link; a file in a new tab with `newTab`. */
export function openBookmark(app: App): Command {
    return async ({ item, newTab }) => {
        if (!item || typeof item !== 'object') throw new Error('openBookmark requires a bookmark');
        const { type, path, query, url } = item as Bookmark,
            tab = newTab === true;
        if (type === 'file' && path) await useNavigation(app, path, tab);
        else if (type === 'folder' && path) {
            const note = app.vault.getAbstractFileByPath(`${path}.md`);
            if (note instanceof TFile) await useNavigation(app, note.path, tab);
        } else if (type === 'search' && query)
            app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(query);
        else if (type === 'graph') app.commands.executeCommandById('graph:open');
        else if (type === 'url' && url) window.open(url);
    };
}

const displayName = (item: Bookmark): string => {
    if (item.title) return item.title;
    if (item.type === 'file' && item.path)
        return (item.path.split('/').pop() ?? item.path).replace(/\.(md|base|canvas)$/, '');
    if (item.type === 'search') return item.query ?? 'Search';
    if (item.type === 'url') return item.url ?? 'Link';
    if (item.type === 'graph') return 'Graph';
    return item.type;
};
const icons: Record<string, string> = { folder: 'folder', search: 'search', graph: 'git-fork', url: 'globe' };

export const bookmarkFunctions = {
    /** The top-level groups named in comma-separated text, in its order, the first of each title; every top-level group when it names none. */
    bookmarkGroups: pure(['items', 'names'], ({ items, names }) => {
        const groups = (items as Bookmark[]).filter(item => item.type === 'group');
        if (!String(names).trim()) return groups;
        return String(names)
            .split(',')
            .map(name => name.trim())
            .filter(Boolean)
            .flatMap(name => groups.find(group => (group.title ?? '') === name) ?? []);
    }),
    bookmarkName: pure(['item'], ({ item }) => displayName(item as Bookmark)),
    bookmarkIcon: pure(['item'], ({ item }) => {
        const { type, path } = item as Bookmark;
        return type === 'file' ? (path?.endsWith('.base') ? 'layout-list' : 'file-text') : (icons[type] ?? 'bookmark');
    }),
    /** A file's bookmark, as a note a query matched stands among bookmarks. */
    fileBookmark: pure(['path'], ({ path }) => ({ type: 'file', path })),
};
