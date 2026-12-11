import sources from 'builtin-sources';
import { App, setIcon, TFile } from 'obsidian';
import { queryEntries } from './bases';
import { useNavigation } from './navigation';

const css = (name: string) => sources.find(source => source.path === `markup/compositions/${name}.css`)!.text;

/** The stylesheet of the DOM helpers a script's api carries, for the whole window. */
export const uiStyles = /*css*/ `
${css('pill')}
${css('meter')}
${css('icon-button')}
.c-prompt-input {
    width: 100%;
    font-variant-numeric: tabular-nums;
}
${css('collapsible')}
.c-skel {
    min-width: 22px;
    min-height: 1.1em;
    border-radius: 10px;
    background: var(--background-modifier-border);
    animation: c-skel-pulse 1.2s ease-in-out infinite;
}
@keyframes c-skel-pulse {
    0%, 100% { opacity: 0.35; }
    50% { opacity: 0.8; }
}
.vault-analytics-grid {
    display: grid !important;
    grid-template-columns: repeat(3, 1fr) !important;
    gap: 1rem !important;
    margin: 1rem auto !important;
    max-width: 900px !important;
}
.vault-analytics-grid > div {
    background: var(--background-primary-alt) !important;
}
@media (max-width: 768px) {
    .vault-analytics-grid {
        grid-template-columns: 1fr !important;
    }
}
${css('stat-card')}
${css('columns')}
`;

function withCls(base: string, cls?: string): string {
    return cls ? `${base} ${cls}` : base;
}

function pill(
    parent: HTMLElement,
    text: string | number,
    opts: { accent?: boolean; cls?: string; heat?: number } = {},
): HTMLElement {
    const el = parent.createEl('span', {
        cls: withCls(opts.accent ? 'c-pill accent' : 'c-pill', opts.cls),
        text: String(text),
    });
    if (opts.heat !== undefined) {
        const heat = Math.max(0, Math.min(1, opts.heat));
        const hue = Math.round(210 - 210 * heat);
        el.style.background = `color-mix(in srgb, hsl(${hue} 70% 52% / 0.55) 70%, hsla(var(--color-accent-hsl), 0.55))`;
    }
    return el;
}

function meter(parent: HTMLElement, percent: number, opts: { title?: string; cls?: string } = {}): HTMLElement {
    const clamped = Math.max(0, Math.min(100, percent));
    const el = parent.createEl('div', {
        cls: withCls('c-meter', opts.cls),
        attr: { title: opts.title ?? `${clamped}%` },
    });
    el.style.setProperty('--progress', `${clamped}%`);
    return el;
}

function iconButton(
    parent: HTMLElement,
    icon: string,
    opts: { onClick: (e: MouseEvent) => void; cls?: string; tooltip?: string },
): HTMLElement {
    const btn = parent.createEl('button', {
        cls: withCls('c-icon-btn', opts.cls),
        attr: opts.tooltip ? { 'aria-label': opts.tooltip } : {},
    });
    btn.type = 'button';
    setIcon(btn, icon);
    btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        opts.onClick(e);
    });
    btn.addEventListener('auxclick', e => e.stopPropagation());
    return btn;
}

function toggleChevron(parent: HTMLElement): HTMLElement {
    const toggle = parent.createEl('span', { cls: 'c-toggle' });
    setIcon(toggle, 'chevron-down');
    return toggle;
}

interface CollapsibleHandle {
    group: HTMLElement;
    header: HTMLElement;
    body: HTMLElement;
    toggle: HTMLElement;
    setCollapsed: (collapsed: boolean) => void;
}

function collapsible(
    parent: HTMLElement,
    opts: {
        cls?: string;
        headerCls?: string;
        bodyCls?: string;
        collapsed?: boolean;
        expandable?: boolean;
        ignoreSelector?: string;
        onToggle?: (collapsed: boolean) => void;
    } = {},
): CollapsibleHandle {
    const group = parent.createEl('div', { cls: withCls('c-collapsible', opts.cls) });
    const expandable = opts.expandable !== false;
    if (!expandable) group.addClass('is-empty');
    if (opts.collapsed || !expandable) group.addClass('collapsed');

    const header = group.createEl('div', { cls: withCls('c-collapsible-header', opts.headerCls) });
    const toggle = toggleChevron(header);
    const body = group.createEl('div', { cls: withCls('c-collapsible-body', opts.bodyCls) });

    const setCollapsed = (collapsed: boolean) => group.toggleClass('collapsed', collapsed || !expandable);
    header.addEventListener('click', e => {
        if (!expandable) return;
        if (opts.ignoreSelector && (e.target as HTMLElement).closest(opts.ignoreSelector)) return;
        const collapsed = !group.hasClass('collapsed');
        setCollapsed(collapsed);
        opts.onToggle?.(collapsed);
    });

    return { group, header, body, toggle, setCollapsed };
}

function bindNav(el: HTMLElement, app: App, path: string, opts: { stop?: boolean; ignore?: string } = {}): void {
    const go = (e: MouseEvent, newTab: boolean) => {
        if (opts.ignore && (e.target as HTMLElement).closest(opts.ignore)) return;
        e.preventDefault();
        if (opts.stop) e.stopPropagation();
        void useNavigation(app, path, newTab);
    };
    el.addEventListener('click', e => go(e, e.ctrlKey || e.metaKey));
    el.addEventListener('auxclick', e => {
        if (e.button === 1) go(e, true);
    });
}

async function atomicSwap(container: HTMLElement, build: (built: HTMLElement) => void | Promise<void>): Promise<void> {
    const built = document.createElement('div');
    await build(built);
    container.empty();
    while (built.firstChild) container.appendChild(built.firstChild);
}

interface CardOptions {
    title: string;
    color: string;
    value: string;
    suffix?: string;
    subtitle?: string;
}

function grid(parent: HTMLElement, className = 'vault-analytics-grid'): HTMLElement {
    return parent.createEl('div', { cls: className });
}

function card(parent: HTMLElement, options: CardOptions): HTMLElement {
    const { title, color, value, suffix = '', subtitle = '' } = options;

    const el = parent.createEl('div', { cls: 'c-card' });
    el.style.borderLeftColor = color;

    const titleEl = el.createEl('strong', { cls: 'c-card-title', text: title });
    titleEl.style.color = color;

    el.appendChild(document.createElement('br'));
    el.createEl('span', { cls: 'c-card-value', text: value });
    if (suffix) el.appendText(` ${suffix}`);

    el.appendChild(document.createElement('br'));
    if (subtitle) el.createEl('small', { cls: 'c-card-subtitle', text: subtitle });

    return el;
}

/**
 * Applies the last saved height as min-height so async content lands into
 * reserved space. The returned release() clears the reservation and saves the
 * settled height, deferring measurement until the container is attached.
 */
function reserveHeight(app: App, container: HTMLElement, key: string): () => void {
    try {
        const h = Number(app.loadLocalStorage(key));
        if (h > 0) container.style.minHeight = `${h}px`;
    } catch {
        /* no reserved height */
    }

    return () => {
        container.style.minHeight = '';
        const save = (retries: number) => {
            if (container.isConnected && container.offsetHeight > 0) {
                try {
                    app.saveLocalStorage(key, container.offsetHeight);
                } catch {
                    /* cache only */
                }
            } else if (retries > 0) {
                setTimeout(() => save(retries - 1), 500);
            }
        };
        save(6);
    };
}

interface QueryResult {
    file: TFile;
    fm: Record<string, any>;
}

const styleCache = new Map<string, Promise<void>>();
const jsonCache = new Map<string, { data: any; expires: number }>();

/** What a script's api carries besides its run: the DOM helpers, stylesheet and JSON loading, and note queries. */
export function scriptHelpers(app: App) {
    return {
        pill,
        meter,
        iconButton,
        toggleChevron,
        collapsible,
        bindNav,
        atomicSwap,
        reserveHeight,
        grid,
        card,

        loadStyle(url: string): Promise<void> {
            const existing = styleCache.get(url);
            if (existing) return existing;

            const promise = new Promise<void>((resolve, reject) => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = url;
                link.addEventListener('load', () => resolve());
                link.addEventListener('error', () => {
                    styleCache.delete(url);
                    reject(new Error(`Failed to load stylesheet: ${url}`));
                });
                document.head.appendChild(link);
            });

            styleCache.set(url, promise);
            return promise;
        },

        async fetchJSON<T = any>(url: string, cacheMins = 5): Promise<T> {
            const cached = jsonCache.get(url);
            if (cached && Date.now() < cached.expires) return cached.data as T;

            const res = await fetch(url);
            if (!res.ok) throw new Error(`Fetch failed (${res.status}): ${url}`);
            const data = await res.json();
            jsonCache.set(url, { data, expires: Date.now() + cacheMins * 60_000 });
            return data as T;
        },

        async queryBase(raw: string): Promise<Array<QueryResult & { value(id: string): unknown }>> {
            return (await queryEntries(app, raw)).map(e => ({
                file: e.file,
                fm: (app.metadataCache.getFileCache(e.file)?.frontmatter as Record<string, any>) || {},
                value: e.value,
            }));
        },

        query(path?: string, filter?: (result: QueryResult) => boolean): QueryResult[] {
            const results: QueryResult[] = [];
            for (const file of app.vault.getMarkdownFiles()) {
                if (path && !file.path.startsWith(path)) continue;
                const cache = app.metadataCache.getFileCache(file);
                const fm = (cache?.frontmatter as Record<string, any>) || {};
                const result = { file, fm };
                if (filter && !filter(result)) continue;
                results.push(result);
            }
            return results;
        },
    };
}
