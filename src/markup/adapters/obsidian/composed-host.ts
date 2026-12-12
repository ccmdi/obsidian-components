import { MarkdownRenderChild, Notice, Plugin } from 'obsidian';
import type Muuri from 'muuri';
import { compile } from '../../authoring/compile';
import { Program } from '../../authoring/terms';
import { Source } from '../../authoring/source';
import { Lifetime } from '../../kernel/lifetime';
import { ComposedRuntime, Place } from '../../composed';
import { dialogCommands, Modals } from './dialogs';
import { widgetGrid } from './widget-grid';
import { ownedBy } from './host';
import { ScriptHost } from './script';
import { highlightFences } from './code-highlight';

const fence = 'component';
/** Live Preview turns a block back into its source on a press anywhere in it, so a press on a control goes no further than the block. */
const pressEvents = ['click', 'mousedown', 'pointerdown', 'touchstart', 'touchend'] as const;
const keepControlPresses = (event: Event) => {
    if ((event.target as Element).closest?.('input, button, select, textarea')) event.stopPropagation();
};
/** A source as the component block that holds it. */
export const fenced = (source: string) => `\`\`\`${fence}\n${source}\n\`\`\``;

/** A note block as hosted: its note, the text it rendered, and its fence's lines in the note as Obsidian reports them now. */
export interface NoteBlock extends Source {
    section(): { lineStart: number; lineEnd: number } | null;
}

/** What the plugin lends the host from its own side: the grid library, the modal classes the dialogs open, and what a script runs with. */
export interface Libraries {
    Grid: typeof Muuri;
    modals: Modals;
    scripts: ScriptHost;
}

export class ComposedHost {
    readonly runtime: ComposedRuntime;
    readonly blocks = new WeakMap<Element, NoteBlock>();
    private registrations = new Map<string, { text: string; off: () => void }>();
    private loaded: { folder: string; done: Promise<void> } | undefined;
    constructor(
        private plugin: Plugin,
        private folder: () => string,
        readonly libraries: Libraries,
    ) {
        this.runtime = new ComposedRuntime(plugin.app, ownedBy(plugin), libraries.scripts);
        this.runtime.lifetime.own(
            this.runtime.installPackage({
                namespace: 'obsidian',
                sources: [],
                elements: { 'widget-grid': widgetGrid(plugin.app, libraries.Grid) },
                commands: dialogCommands(plugin.app, libraries.modals),
            }),
        );
        plugin.registerMarkdownCodeBlockProcessor(fence, (text, el, ctx) => {
            const owner = this.runtime.lifetime.child(),
                child = new MarkdownRenderChild(el);
            child.register(() => owner.dispose());
            for (const type of pressEvents) child.registerDomEvent(el, type, keepControlPresses);
            ctx.addChild(child);
            this.blocks.set(el, { path: ctx.sourcePath, text, section: () => ctx.getSectionInfo(el) });
            return this.host(
                { path: ctx.sourcePath, text, lineOffset: (ctx.getSectionInfo(el)?.lineStart ?? -1) + 1 },
                el,
                owner,
                { kind: 'note', path: ctx.sourcePath },
            );
        });
        highlightFences(plugin, fence);
        plugin.app.workspace.onLayoutReady(() => {
            for (const event of ['create', 'modify', 'delete'] as const)
                plugin.registerEvent(
                    plugin.app.vault.on(event as 'modify', file => {
                        if (this.inFolder(file.path)) this.reload();
                    }),
                );
            plugin.registerEvent(
                plugin.app.vault.on('rename', (file, old) => {
                    if (this.inFolder(file.path) || this.inFolder(old)) this.reload();
                }),
            );
            void this.ready();
        });
    }
    /** The one way a component source is hosted, as a note's block or in a sidebar: rendered at an element in a place for as long as `owner` lives. */
    async host(source: Source, el: HTMLElement, owner: Lifetime, place: Place): Promise<void> {
        el.addClass('component');
        try {
            const program = compile(source);
            const key = soleCall(program);
            if (key) el.dataset.componentKey = key;
            await this.ready();
            if (!owner.disposed) this.runtime.mount(program, el, owner, place);
        } catch (error) {
            if (!owner.disposed) el.createEl('pre', { cls: 'component-error', text: (error as Error).message });
        }
    }
    private inFolder(path: string): boolean {
        const folder = this.folder();
        return !!folder && /\.(component|css)$/.test(path) && path.slice(0, path.lastIndexOf('/')) === folder;
    }
    ready(): Promise<void> {
        if (this.loaded?.folder !== this.folder()) this.reload();
        return this.loaded!.done;
    }
    private reload(): void {
        const folder = this.folder(),
            previous = this.loaded?.done ?? Promise.resolve();
        this.loaded = {
            folder,
            done: previous
                .then(() => this.sync(folder))
                .catch(error => {
                    new Notice((error as Error).message);
                }),
        };
    }
    /** The markup and stylesheets of the components folder, in name order. */
    async folderSources(folder = this.folder()): Promise<Source[]> {
        const adapter = this.plugin.app.vault.adapter;
        const paths =
            folder && (await adapter.exists(folder))
                ? (await adapter.list(folder)).files.filter(path => /\.(component|css)$/.test(path)).sort()
                : [];
        return Promise.all(paths.map(async path => ({ path, text: await adapter.read(path) })));
    }
    private async sync(folder: string): Promise<void> {
        const sources = await this.folderSources(folder),
            paths = sources.map(source => source.path);
        if (this.runtime.lifetime.disposed) return;
        for (const [path, entry] of this.registrations)
            if (!paths.includes(path)) {
                entry.off();
                this.registrations.delete(path);
            }
        for (const source of sources) {
            if (this.registrations.get(source.path)?.text === source.text) continue;
            try {
                const off = this.runtime.install(source);
                this.registrations.get(source.path)?.off();
                this.registrations.set(source.path, { text: source.text, off });
            } catch (error) {
                new Notice((error as Error).message);
            }
        }
    }
}

export function soleCall(program: Program): string | undefined {
    const [only, ...rest] = program.body;
    return only?.kind === 'call' && !only.dynamic && !rest.length ? only.name : undefined;
}
