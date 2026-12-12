// Mock obsidian module for testing
export class TFile {
    path = '';
    basename = '';
    extension = 'md';
    stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder {
    path = '';
    children: (TFile | TFolder)[] = [];
}

export class App {}
export class FileSystemAdapter {}
export class Modal {}
export class Setting {}
export class PluginSettingTab {}
export class AbstractInputSuggest<T> {}
export class Notice {
    static shown: string[] = [];
    constructor(message: string) {
        Notice.shown.push(message);
    }
}
export class BasesView {}
export class Component {
    loaded = false;
    load(): void {
        this.loaded = true;
    }
    unload(): void {
        this.loaded = false;
    }
}
/** Renders markdown as a paragraph of its text; a test may replace `render`. */
export const MarkdownRenderer = {
    render: (
        _app: unknown,
        markdown: string,
        el: HTMLElement,
        _sourcePath: string,
        _component: Component,
    ): Promise<void> => {
        const paragraph = el.ownerDocument.createElement('p');
        paragraph.append(el.ownerDocument.createTextNode(markdown));
        el.append(paragraph);
        return Promise.resolve();
    },
};
/** Answers every `requestUrl`; a test may replace `answer`, and none is answered until it does. */
export const requests = {
    answer: (request: { url: string }): Promise<{ json: any }> =>
        Promise.reject(new Error(`No answer for ${request.url}`)),
};
export function requestUrl(request: { url: string }): Promise<{ json: any }> {
    return requests.answer(request);
}
/** A render child: what it registers runs when the test unloads it. */
export class MarkdownRenderChild {
    private disposers: (() => void)[] = [];
    constructor(readonly containerEl: unknown) {}
    register(dispose: () => void): void {
        this.disposers.push(dispose);
    }
    registerDomEvent(el: HTMLElement, type: string, listener: (event: Event) => void): void {
        el.addEventListener(type, listener);
        this.register(() => el.removeEventListener(type, listener));
    }
    unload(): void {
        this.disposers.splice(0).forEach(dispose => dispose());
    }
}
/** A view in a leaf the test makes: the leaf brings the app and the element the view's content goes in. */
export class ItemView {
    app: any;
    contentEl: any;
    constructor(readonly leaf: { app: unknown; contentEl: unknown }) {
        this.app = leaf.app;
        this.contentEl = leaf.contentEl;
    }
    async setState(_state: unknown, _result: unknown): Promise<void> {}
    onPaneMenu(_menu: unknown, _source: string): void {}
}

export function normalizePath(path: string): string {
    return path.replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '') || '/';
}

export function getAllTags(cache: CachedMetadata): string[] {
    return [
        ...(cache.frontmatter?.tags ?? []).map((tag: string) => `#${tag}`),
        ...(cache.tags ?? []).map(tag => tag.tag),
    ];
}

export interface CachedMetadata {
    frontmatter?: Record<string, any>;
    tags?: { tag: string }[];
}

export interface MarkdownPostProcessorContext {
    sourcePath: string;
}
