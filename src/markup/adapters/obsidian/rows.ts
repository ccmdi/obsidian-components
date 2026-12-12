import { App, getAllTags, TFile } from 'obsidian';
import { BaseQuerySpec, FeedEntry, queryEntries, specWeight, trackAppFeeds } from './bases';
import { Publication, Resource } from '../../kernel/resources';
import { unreportedWrite } from './properties';

const baseNamespaces = ['note', 'formula', 'file'];
/** A query summing open tasks: what weighs a note by them in the query grammar. */
const summingOpenTasks: BaseQuerySpec = { source: { type: 'inline', filter: '' }, sum: 'openTasks' };
class NoteRow {}
/** Each row's record of the member ids read from any row of its answer. */
const recorded = new WeakMap<object, Set<string>>();

function noteTags(app: App, file: TFile): string[] {
    const cache = app.metadataCache.getFileCache(file);
    return cache ? [...new Set((getAllTags(cache) ?? []).map(tag => tag.replace(/^#/, '')))] : [];
}

/** A Base value as text; its null reads as absent. */
function baseValue(entry: FeedEntry, id: string): string | undefined {
    const value = entry.value(id);
    return value == null || String(value) === 'null' ? undefined : String(value);
}

/**
 * A note a query matched, read like data and resolved at each read: `path`, `name` (its basename), `mtime`, `ctime`, `tags`, `openTasks` as the query grammar counts them
 * and each of `known`, and any other member is the note's property of that name, else the Base's value for that id; `formula.x` reads the Base formula.
 * Every member read is recorded in `read`, by its id.
 */
export function noteRow(
    app: App,
    entry: FeedEntry,
    read: Set<string>,
    known: Record<string, unknown> = {},
): Record<string, unknown> {
    const file = entry.file;
    const own: Record<string, () => unknown> = {
        path: () => file.path,
        name: () => file.basename,
        mtime: () => file.stat.mtime,
        ctime: () => file.stat.ctime,
        tags: () => noteTags(app, file),
        openTasks: () => specWeight(app, file, summingOpenTasks),
        ...Object.fromEntries(Object.entries(known).map(([member, value]) => [member, () => value])),
    };
    const namespace = (prefix: string) =>
        new Proxy(new NoteRow(), {
            get: (_, part) => {
                if (typeof part !== 'string') return undefined;
                read.add(`${prefix}.${part}`);
                return baseValue(entry, `${prefix}.${part}`);
            },
        });
    const row = new Proxy(new NoteRow(), {
        get: (_, member) => {
            if (typeof member !== 'string') return undefined;
            if (Object.prototype.hasOwnProperty.call(own, member)) {
                read.add(member);
                return own[member]();
            }
            const written = unreportedWrite(file, member);
            if (written) {
                read.add(member);
                return written.value;
            }
            const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
            if (frontmatter && Object.prototype.hasOwnProperty.call(frontmatter, member)) {
                read.add(member);
                return frontmatter[member];
            }
            if (baseNamespaces.includes(member)) return namespace(member);
            read.add(member);
            return baseValue(entry, member);
        },
    }) as Record<string, unknown>;
    recorded.set(row, read);
    return row;
}

/** A row as a plain record of the members read from its answer's rows, namespaced ids nested: what reads the same way once revived. */
export function plainRow(row: Record<string, unknown>): Record<string, unknown> {
    const ids = recorded.get(row);
    if (!ids) throw new Error('Only a query row has a plain form');
    const record: Record<string, unknown> = {};
    for (const id of ids) {
        const [first, second] = id.split('.'),
            outer = row[first];
        const value =
            second === undefined ? outer : outer == null ? undefined : (outer as Record<string, unknown>)[second];
        if (value === undefined || value instanceof NoteRow) continue;
        if (second === undefined) record[first] = value;
        else ((record[first] ??= {}) as Record<string, unknown>)[second] = value;
    }
    return record;
}

/** The notes a query matches, as rows in the Base's order, published again whenever a feed the query reads signals a change. */
export function queryRows(app: App): Resource<{ query: string }, Record<string, unknown>[]> {
    return {
        key: input => input.query,
        kept: { plain: rows => rows.map(plainRow), revive: records => records as Record<string, unknown>[] },
        open(input, sink, lifetime) {
            if (typeof input.query !== 'string' || !input.query.trim()) throw new Error('rows requires a query');
            const read = new Set<string>(),
                publication = new Publication(lifetime, sink);
            const publish = () =>
                publication.read(
                    () => queryEntries(tracked, input.query),
                    entries => entries.map(entry => noteRow(app, entry, read)),
                );
            const tracked = trackAppFeeds(app, feed => {
                lifetime.own(feed.subscribe(publish));
            });
            publish();
        },
    };
}
