import * as obsidian from 'obsidian';
import { App, MarkdownPostProcessorContext } from 'obsidian';
import { BaseFeed, trackAppFeeds } from './bases';
import { Lifetime } from '../../kernel/lifetime';
import { drawing } from '../../view/drawing';
import { NodeDriver } from '../../view/model';
import { Scripts } from './scripts';

type Signal = (notify: () => void) => () => void;
/** What a script reaches of the plugin beyond its app: whether scripts may run, and what it hands a script besides its element and its run. */
export interface ScriptHost {
    trusted(): boolean;
    /** The context and the api helpers for a run of a script in the note at `sourcePath`, what they mount living as long as the run. */
    scope(
        app: App,
        sourcePath: string,
        run: Lifetime,
    ): { ctx: MarkdownPostProcessorContext; api: Record<string, unknown> };
}

type RunState = 'idle' | 'queued' | 'running' | 'stale';
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;

/** One script element's runs: one at a time, the next asked for while one runs starting once it ends, each going before the next begins. */
class Runs {
    private state: RunState = 'idle';
    private run: Lifetime | undefined;
    constructor(
        private code: string,
        private sourcePath: string,
        private anchor: HTMLElement,
        private owner: Lifetime,
        private app: App,
        private scripts: Scripts,
        private host: ScriptHost,
    ) {}
    invalidate(): void {
        if (this.state === 'running') this.state = 'stale';
        else if (this.state === 'idle') {
            this.state = 'queued';
            queueMicrotask(() => void this.execute());
        }
    }
    private async execute(): Promise<void> {
        if (this.owner.disposed) return;
        this.state = 'running';
        this.run?.dispose();
        const run = (this.run = this.owner.child()),
            drawn = drawing(this.anchor),
            watched = new Set<string>();
        run.own(() => drawn.clear());
        const watch = (key: string, signal: Signal) => {
            if (watched.has(key)) return;
            watched.add(key);
            run.own(signal(() => this.invalidate()));
        };
        try {
            const app = trackAppFeeds(this.app, (feed: BaseFeed) => watch(`feed:${feed.key}`, feed.signal));
            const { ctx, api } = this.host.scope(app, this.sourcePath, run);
            await new AsyncFunction('app', 'el', 'ctx', 'api', 'obsidian', this.code)(
                app,
                this.anchor,
                ctx,
                {
                    ...api,
                    loadScript: (url: string) => this.scripts.load(url, document),
                    watch,
                    cleanup: (dispose: () => void) => {
                        run.own(dispose);
                    },
                    refresh: () => this.invalidate(),
                },
                obsidian,
            );
        } catch (error) {
            if (!run.disposed) this.anchor.append(failure(this.anchor.ownerDocument, (error as Error).message));
        }
        if (this.owner.disposed) return;
        const stale = (this.state as RunState) === 'stale';
        this.state = 'idle';
        if (stale) this.invalidate();
    }
}

function failure(doc: Document, message: string): HTMLElement {
    const box = doc.createElement('div'),
        label = doc.createElement('strong');
    box.setAttribute('class', 'script-error');
    label.append(doc.createTextNode('script error: '));
    box.append(label, doc.createTextNode(message));
    return box;
}

/**
 * The note author's own script, its children verbatim, run as the body of an async function given `el`, the element
 * its call renders in, which it draws into; `app`, which runs it again when a Base it queried changes; `ctx`, for the note at `source`; `api`, whose
 * `loadScript` loads into this window's document through `scripts`; and `obsidian`. A run's drawing, watches and cleanups go before the next run
 * and with the element; a run that throws shows its error after what it drew. Made while scripts are untrusted, it runs nothing and draws nothing.
 */
export function scriptElement(app: App, scripts: Scripts, host: ScriptHost): NodeDriver {
    return {
        args: {
            content: { type: 'verbatim', required: true, params: {} },
            source: { type: 'string', required: true, params: {} },
        },
        make(props, owner, _doc, anchor) {
            if (host.trusted())
                new Runs(String(props.content), String(props.source), anchor, owner, app, scripts, host).invalidate();
            return { node: null };
        },
    };
}
