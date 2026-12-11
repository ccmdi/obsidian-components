import {
    App,
    BasesView,
    CachedMetadata,
    Component,
    Debouncer,
    EventRef,
    Plugin,
    QueryController,
    TFile,
} from 'obsidian';
import { taskMark } from '../../standard/tasks';

const FEED_VIEW_TYPE = 'components-feed';
let feedViewRegistered = false;

class FeedView extends BasesView {
    readonly type = FEED_VIEW_TYPE;
    constructor(controller: QueryController) {
        super(controller);
    }
    onDataUpdated(): void {
        /* data is read straight off the controller; nothing to draw */
    }
}

export function registerFeedView(plugin: Plugin): void {
    feedViewRegistered = plugin.registerBasesView(FEED_VIEW_TYPE, {
        name: 'Feed (data only)',
        icon: 'rss',
        factory: controller => new FeedView(controller),
    });
}

export interface BaseQuerySpec {
    source: { type: 'file'; path: string; view?: string } | { type: 'inline'; filter: string };
    ext?: ExtClause[][];
    sum?: string;
    unless?: BaseQuerySpec;
}

interface ExtClause {
    prop: string;
    op: '>' | '<' | '>=' | '<=' | '==' | '!=';
    value: number | string;
}

const EXT_PROPS: Record<string, (file: TFile, cache: CachedMetadata | null) => number> = {
    openTasks: (_file, cache) =>
        cache?.listItems?.filter(li => li.task !== undefined && taskMark(li.task) === 'open').length ?? 0,
};

export function specWeight(app: App, file: TFile, spec: BaseQuerySpec): number {
    if (!spec.sum) return 1;
    return EXT_PROPS[spec.sum](file, app.metadataCache.getFileCache(file));
}

function parseQuerySpec(raw: string): BaseQuerySpec | null {
    let unless: BaseQuerySpec | undefined;
    const unlessIdx = raw.indexOf(' UNLESS ');
    if (unlessIdx !== -1) {
        const parsed = parseQuerySpec(raw.slice(unlessIdx + 8));
        if (!parsed) return null;
        unless = parsed;
        raw = raw.slice(0, unlessIdx);
    }
    let sum: string | undefined;
    const sumMatch = raw.match(/\s+SUM\s+([a-zA-Z_]\w*)\s*$/);
    if (sumMatch) {
        if (!(sumMatch[1] in EXT_PROPS)) return null;
        sum = sumMatch[1];
        raw = raw.slice(0, sumMatch.index);
    }
    const [target, ...extParts] = raw.split(/\s+WHERE\s+/);

    const ext: ExtClause[][] = [];
    for (const disjunct of extParts.join(' AND ').split(/\s+OR\s+/)) {
        const group: ExtClause[] = [];
        for (const part of disjunct.split(/\s+AND\s+/).filter(Boolean)) {
            const m = part.trim().match(/^([a-zA-Z_][\w.]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?|'[^']*'|"[^"]*")$/);
            if (!m) return null;
            const literal = m[3];
            group.push({
                prop: m[1],
                op: m[2] as ExtClause['op'],
                value: /^['"]/.test(literal) ? literal.slice(1, -1) : Number(literal),
            });
        }
        if (group.length) ext.push(group);
    }

    const trimmed = target.trim();
    if (!trimmed) return null;
    let source: BaseQuerySpec['source'];
    if (trimmed.includes('.base')) {
        const hash = trimmed.indexOf('#');
        source = {
            type: 'file',
            path: hash === -1 ? trimmed : trimmed.slice(0, hash).trim(),
            view: hash === -1 ? undefined : trimmed.slice(hash + 1).trim(),
        };
    } else {
        source = { type: 'inline', filter: trimmed };
    }
    return { source, ext: ext.length ? ext : undefined, sum, unless };
}

function matchesExt(app: App, entry: FeedEntry, ext: ExtClause[][]): boolean {
    const cache = app.metadataCache.getFileCache(entry.file);
    return ext.some(group =>
        group.every(({ prop, op, value }) => {
            const raw = prop in EXT_PROPS ? EXT_PROPS[prop](entry.file, cache) : entry.value(prop);
            const cmp = typeof value === 'number' ? Number(raw) - value : String(raw ?? '').localeCompare(value);
            switch (op) {
                case '>':
                    return cmp > 0;
                case '<':
                    return cmp < 0;
                case '>=':
                    return cmp >= 0;
                case '<=':
                    return cmp <= 0;
                case '==':
                    return cmp === 0;
                case '!=':
                    return cmp !== 0;
            }
        }),
    );
}

interface BaseQuery {
    file: TFile;
    views: Array<{ name: string; type: string }>;
    constructor: { fromString(text: string): BaseQuery };
}

interface BaseEmbed extends Component {
    loadFile(): Promise<void>;
    controller: {
        results: Map<TFile, unknown>;
        query: BaseQuery;
        setQuery(query: BaseQuery): void;
        selectView(name: string): void;
        updateCurrentFile(file: TFile): void;
        update(): void;
        requestNotifyView: Debouncer<[], void>;
        getQueryViewNames(): string[];
    };
}

function resolveBaseFile(app: App, path?: string): TFile | null {
    if (!path) {
        return app.vault.getFiles().find(f => f.extension === 'base') ?? null;
    }
    const file = app.vault.getAbstractFileByPath(path) ?? app.metadataCache.getFirstLinkpathDest(path, '');
    return file instanceof TFile && file.extension === 'base' ? file : null;
}

export interface FeedEntry {
    file: TFile;
    value(id: string): unknown;
}

const DISPOSE_LINGER_MS = 60_000;
const EMIT_QUIET_MS = 100;
const READY_TIMEOUT_MS = 3000;

/**
 * A persistent headless Bases query. The underlying QueryController keeps its
 * results current as the vault changes, so reads are free after the first
 * settle and subscribers hear about every change - no polling, no re-query.
 * Bases only re-notifies on property changes, so body edits to a matched note
 * (tasks, sections) are relayed from the metadata cache.
 */
export class BaseFeed {
    readonly ready: Promise<void>;
    private subscribers = new Set<() => void>();
    private embed: BaseEmbed | null = null;
    private container: HTMLElement | null = null;
    private emitTimer: number | null = null;
    private disposeTimer: number | null = null;
    private metadataRef: EventRef | null = null;
    private lastSignature: string | null = null;
    private disposed = false;

    /** Notified on every result change after the initial settle */
    readonly signal = (notify: () => void) => this.subscribe(notify);

    constructor(
        private app: App,
        readonly key: string,
        source: BaseQuerySpec['source'],
    ) {
        this.ready = this.init(source);
    }

    private async init(source: BaseQuerySpec['source']): Promise<void> {
        const file = resolveBaseFile(this.app, source.type === 'file' ? source.path : undefined);
        if (!file) return;

        const embedCreator = (
            this.app as unknown as {
                embedRegistry: {
                    embedByExtension: Record<
                        string,
                        (ctx: { app: App; containerEl: HTMLElement }, file: TFile, subpath: string) => BaseEmbed
                    >;
                };
            }
        ).embedRegistry?.embedByExtension?.base;
        if (!embedCreator) return;

        // The query pipeline only runs for views living in the document; keep it offscreen
        this.container = document.body.createDiv();
        this.container.style.cssText =
            'position: fixed; left: -9999px; top: 0; width: 800px; height: 600px; overflow: hidden;';
        this.embed = embedCreator({ app: this.app, containerEl: this.container }, file, '');

        let settle: () => void;
        const settled = new Promise<void>(resolve => {
            settle = resolve;
        });
        const readyTimeout = window.setTimeout(() => settle(), READY_TIMEOUT_MS);

        try {
            this.embed.load();
            await this.embed.loadFile();
            const controller = this.embed.controller;

            // Results land without a single completion event; emit on notify-quiescence
            const debounced = controller.requestNotifyView;
            const notify: Debouncer<[], void> = Object.assign(
                () => {
                    debounced();
                    this.emit(false, settle);
                    return notify;
                },
                {
                    run: () => {
                        debounced.run();
                        this.emit(false, settle);
                    },
                    cancel: () => {
                        debounced.cancel();
                        return notify;
                    },
                },
            );
            controller.requestNotifyView = notify;
            this.metadataRef = this.app.metadataCache.on('changed', changed => {
                if (controller.results?.has(changed)) this.emit(true);
            });

            const viewType = feedViewRegistered ? FEED_VIEW_TYPE : 'table';
            if (source.type === 'inline') {
                const yaml = `filters:\n  and:\n    - ${source.filter}\nviews:\n  - type: ${viewType}\n    name: All\n`;
                const query = controller.query.constructor.fromString(yaml);
                query.file = controller.query.file;
                controller.setQuery(query);
                controller.selectView('All');
            } else {
                const viewName =
                    source.view && controller.getQueryViewNames().includes(source.view)
                        ? source.view
                        : controller.getQueryViewNames()[0];
                if (feedViewRegistered) {
                    const query = controller.query;
                    const view = query.views.find(v => v.name === viewName);
                    if (view) view.type = FEED_VIEW_TYPE;
                    controller.setQuery(query);
                }
                if (viewName) controller.selectView(viewName);
            }
            controller.updateCurrentFile(file);
            controller.update();
            await settled;
        } catch {
            this.dispose();
        } finally {
            window.clearTimeout(readyTimeout);
        }
    }

    private resultSignature(): string {
        const results = this.embed?.controller?.results;
        if (!results) return '';
        return Array.from(results.keys(), f => `${f.path}|${f.stat.mtime}`).join('\n');
    }

    private emit(force = false, then?: () => void): void {
        if (this.emitTimer) window.clearTimeout(this.emitTimer);
        this.emitTimer = window.setTimeout(() => {
            const sig = this.resultSignature();
            const changed = this.lastSignature !== null && (force || sig !== this.lastSignature);
            this.lastSignature = sig;
            then?.();
            if (changed) for (const cb of this.subscribers) cb();
        }, EMIT_QUIET_MS);
    }

    files(ext?: ExtClause[][]): TFile[] {
        return this.entries(ext).map(e => e.file);
    }

    entries(ext?: ExtClause[][]): FeedEntry[] {
        const results = this.embed?.controller?.results;
        if (!results) return [];
        const entries = Array.from(results.entries()).map(([file, entry]) => ({
            file,
            value: (id: string): unknown => {
                try {
                    return (entry as { getValue(id: string): unknown }).getValue(id);
                } catch {
                    return undefined;
                }
            },
        }));
        return ext ? entries.filter(e => matchesExt(this.app, e, ext)) : entries;
    }

    subscribe(callback: () => void): () => void {
        this.subscribers.add(callback);
        if (this.disposeTimer) {
            window.clearTimeout(this.disposeTimer);
            this.disposeTimer = null;
        }
        return () => {
            this.subscribers.delete(callback);
            if (this.subscribers.size === 0) {
                this.disposeTimer = window.setTimeout(() => {
                    if (this.subscribers.size === 0) this.dispose();
                }, DISPOSE_LINGER_MS);
            }
        };
    }

    destroy(): void {
        this.dispose();
    }

    private dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        feeds.delete(this.key);
        if (this.emitTimer) window.clearTimeout(this.emitTimer);
        if (this.disposeTimer) window.clearTimeout(this.disposeTimer);
        if (this.metadataRef) this.app.metadataCache.offref(this.metadataRef);
        this.embed?.unload();
        this.container?.remove();
        this.embed = null;
        this.container = null;
    }
}

const feeds = new Map<string, BaseFeed>();
const appTrackers = new WeakMap<App, (feed: BaseFeed) => void>();

export function trackAppFeeds(app: App, onFeed: (feed: BaseFeed) => void): App {
    const raw = (appTrackers.has(app) ? Object.getPrototypeOf(app) : app) as App;
    const proxy = Object.create(raw) as App;
    const watched = new Set<BaseFeed>();
    appTrackers.set(proxy, feed => {
        if (watched.has(feed)) return;
        watched.add(feed);
        onFeed(feed);
    });
    return proxy;
}

export async function queryEntries(app: App, raw: string): Promise<FeedEntry[]> {
    const spec = parseQuerySpec(raw);
    if (!spec) return [];
    if (spec.unless) {
        const suppressor = acquireFeed(app, spec.unless);
        await suppressor.ready;
        if (suppressor.files(spec.unless.ext).length > 0) return [];
    }
    const feed = acquireFeed(app, spec);
    await feed.ready;
    return feed.entries(spec.ext);
}

export function disposeAllFeeds(): void {
    for (const feed of [...feeds.values()]) feed.destroy();
}

function acquireFeed(app: App, spec: BaseQuerySpec): BaseFeed {
    const key =
        spec.source.type === 'file'
            ? `file:${spec.source.path}#${spec.source.view ?? ''}`
            : `inline:${spec.source.filter}`;
    let feed = feeds.get(key);
    if (!feed) {
        const rawApp = (appTrackers.has(app) ? Object.getPrototypeOf(app) : app) as App;
        feed = new BaseFeed(rawApp, key, spec.source);
        feeds.set(key, feed);
    }
    appTrackers.get(app)?.(feed);
    return feed;
}
