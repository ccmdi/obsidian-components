import { NodeDriver } from '../src/markup/view/model';

/** The slice of the DOM a block renders through, with every IntersectionObserver it creates counted. */
class FakeNode {
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    nodeValue: string | null = null;
    constructor(
        readonly ownerDocument: FakeDocument,
        readonly nodeType: number,
    ) {}
    get firstChild(): FakeNode | null {
        return this.childNodes[0] ?? null;
    }
    get nextSibling(): FakeNode | null {
        return this.sibling(1);
    }
    get previousSibling(): FakeNode | null {
        return this.sibling(-1);
    }
    private sibling(step: number): FakeNode | null {
        const siblings = this.parentNode?.childNodes;
        return siblings?.[siblings.indexOf(this) + step] ?? null;
    }
    insertBefore(node: FakeNode, before: FakeNode | null): FakeNode {
        node.parentNode?.removeChild(node);
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
        node.parentNode = this;
        return node;
    }
    removeChild(node: FakeNode): FakeNode {
        this.childNodes.splice(this.childNodes.indexOf(node), 1);
        node.parentNode = null;
        return node;
    }
    append(...nodes: FakeNode[]): void {
        for (const node of nodes) this.insertBefore(node, null);
    }
}
class FakeElement extends FakeNode {
    readonly attributes = new Map<string, string>();
    readonly properties = new Map<string, string>();
    readonly listeners = new Map<string, Set<(event: unknown) => void>>();
    readonly isConnected = true;
    readonly style = {
        getPropertyValue: (name: string) => this.properties.get(name) ?? '',
        getPropertyPriority: () => '',
        setProperty: (name: string, value: string) => {
            this.properties.set(name, value);
        },
        removeProperty: (name: string) => {
            this.properties.delete(name);
        },
    };
    readonly classList = {
        contains: (token: string) => this.classes().includes(token),
        add: (...tokens: string[]) => {
            for (const token of tokens)
                if (!this.classes().includes(token)) this.setAttribute('class', [...this.classes(), token].join(' '));
        },
        remove: (token: string) => {
            this.setAttribute(
                'class',
                this.classes()
                    .filter(t => t !== token)
                    .join(' '),
            );
        },
    };
    constructor(
        doc: FakeDocument,
        readonly localName: string,
        readonly namespaceURI: string,
    ) {
        super(doc, 1);
    }
    private classes(): string[] {
        return (this.attributes.get('class') ?? '').split(' ').filter(Boolean);
    }
    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }
    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
    }
    removeAttribute(name: string): void {
        this.attributes.delete(name);
    }
    addEventListener(name: string, listener: (event: unknown) => void): void {
        if (!this.listeners.has(name)) this.listeners.set(name, new Set());
        this.listeners.get(name)!.add(listener);
    }
    removeEventListener(name: string, listener: (event: unknown) => void): void {
        this.listeners.get(name)?.delete(listener);
    }
    getClientRects(): unknown[] {
        return [{}];
    }
    /** Its layout box: what the document lays out for its first class, else nothing. */
    private get box() {
        return this.ownerDocument.boxes.get(this.classes()[0] ?? '') ?? { left: 0, top: 0, width: 0, height: 0 };
    }
    get offsetWidth(): number {
        return this.box.width;
    }
    get offsetHeight(): number {
        return this.box.height;
    }
    getBoundingClientRect() {
        const box = this.box;
        return { ...box, right: box.left + box.width, bottom: box.top + box.height };
    }
    /** The nearest of itself and its ancestors whose tag is one of a comma-separated list of tag names. */
    closest(tags: string): FakeElement | null {
        const names = tags.split(',').map(name => name.trim());
        for (let at: FakeNode | null = this; at; at = at.parentNode)
            if (at instanceof FakeElement && names.includes(at.localName)) return at;
        return null;
    }
    contains(node: FakeNode | null): boolean {
        for (let at = node; at; at = at.parentNode) if (at === this) return true;
        return false;
    }
    onNodeInserted(): () => void {
        return () => {};
    }
    dispatch(name: string, event: Record<string, unknown> = {}): void {
        for (const listener of this.listeners.get(name) ?? [])
            listener({ target: this, stopPropagation() {}, preventDefault() {}, ...event });
    }
    elements(): FakeElement[] {
        return this.childNodes.flatMap(node => (node instanceof FakeElement ? [node, ...node.elements()] : []));
    }
    /** The `data-` attributes by their camel-cased names, as an element's dataset reads and writes them. */
    readonly dataset = new Proxy({} as Record<string, string | undefined>, {
        get: (_, name) =>
            this.getAttribute(`data-${String(name).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`) ?? undefined,
        set: (_, name, value) => {
            this.setAttribute(`data-${String(name).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`, String(value));
            return true;
        },
        deleteProperty: (_, name) => {
            this.removeAttribute(`data-${String(name).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`);
            return true;
        },
    });
    /** Obsidian's element helpers. */
    addClass(token: string): void {
        this.classList.add(token);
    }
    empty(): void {
        for (const node of [...this.childNodes]) this.removeChild(node);
    }
    createEl(tag: string, options: { cls?: string; text?: string } = {}): FakeElement {
        const el = this.ownerDocument.createElement(tag);
        if (options.cls) el.setAttribute('class', options.cls);
        if (options.text) el.append(this.ownerDocument.createTextNode(options.text));
        this.append(el);
        return el;
    }
    get innerHTML(): string {
        return this.childNodes
            .map(node => {
                if (node.nodeType === 3) return node.nodeValue;
                if (!(node instanceof FakeElement)) return '';
                const style = [...node.properties].map(([name, value]) => `${name}: ${value}`).join('; ');
                const attributes = [...node.attributes, ...(style ? [['style', style]] : [])]
                    .map(([name, value]) => ` ${name}="${value}"`)
                    .join('');
                return `<${node.localName}${attributes}>${node.innerHTML}</${node.localName}>`;
            })
            .join('');
    }
}
class FakeDocument {
    observers = 0;
    readonly defaultView: {
        IntersectionObserver: unknown;
        innerWidth: number;
        innerHeight: number;
        setTimeout: typeof setTimeout;
        clearTimeout: typeof clearTimeout;
        ResizeObserver: unknown;
        MutationObserver: unknown;
        requestAnimationFrame: (run: () => void) => unknown;
    };
    readonly body: FakeElement;
    /** Layout boxes by class, as a test lays elements out. */
    readonly boxes = new Map<string, { left: number; top: number; width: number; height: number }>();
    readonly listeners = new Map<string, Set<(event: unknown) => void>>();
    private intersections = new Map<unknown, ((entries: { isIntersecting: boolean }[]) => void)[]>();
    constructor() {
        const doc = this;
        this.defaultView = {
            IntersectionObserver: class {
                constructor(private notify: (entries: { isIntersecting: boolean }[]) => void) {
                    doc.observers++;
                }
                observe(target: unknown) {
                    doc.intersections.set(target, [...(doc.intersections.get(target) ?? []), this.notify]);
                }
                disconnect() {
                    for (const [target, notified] of doc.intersections)
                        doc.intersections.set(target, notified.filter(notify => notify !== this.notify));
                }
            },
            innerWidth: 1000,
            innerHeight: 800,
            setTimeout,
            clearTimeout,
            ResizeObserver: class {
                observe(target: unknown) {
                    if (!target) throw new TypeError('Not an element');
                }
                unobserve(target: unknown) {
                    if (!target) throw new TypeError('Not an element');
                }
                disconnect() {}
            },
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: run => setTimeout(run, 0),
        };
        this.body = this.createElement('body');
    }
    addEventListener(name: string, listener: (event: unknown) => void): void {
        if (!this.listeners.has(name)) this.listeners.set(name, new Set());
        this.listeners.get(name)!.add(listener);
    }
    removeEventListener(name: string, listener: (event: unknown) => void): void {
        this.listeners.get(name)?.delete(listener);
    }
    /** An element entering or leaving view, as its IntersectionObservers hear it. */
    intersect(target: FakeElement, isIntersecting: boolean): void {
        for (const notify of this.intersections.get(target) ?? []) notify([{ isIntersecting }]);
    }
    /** An event bubbling from an element up through its ancestors to the document. */
    dispatch(name: string, target: FakeElement, event: Record<string, unknown> = {}): void {
        for (let at: FakeNode | null = target; at; at = at.parentNode)
            if (at instanceof FakeElement)
                for (const listener of at.listeners.get(name) ?? [])
                    listener({ target, stopPropagation() {}, preventDefault() {}, ...event });
        for (const listener of this.listeners.get(name) ?? []) listener({ target, ...event });
    }
    createElement(tag: string): FakeElement {
        return new FakeElement(this, tag, 'http://www.w3.org/1999/xhtml');
    }
    createElementNS(namespace: string, tag: string): FakeElement {
        return new FakeElement(this, tag, namespace);
    }
    createTextNode(text: string): FakeNode {
        const node = new FakeNode(this, 3);
        node.nodeValue = text;
        return node;
    }
    createComment(text: string): FakeNode {
        const node = new FakeNode(this, 8);
        node.nodeValue = text;
        return node;
    }
    createDocumentFragment(): FakeNode {
        return new FakeNode(this, 11);
    }
}
export function blockElement(): { el: HTMLElement & FakeElement; doc: FakeDocument } {
    const doc = new FakeDocument();
    return { el: doc.createElement('div') as HTMLElement & FakeElement, doc };
}

export function iconElement(document?: ReturnType<typeof blockElement>['doc'], prefix = 'lucide-'): NodeDriver {
    return {
        args: { name: { type: 'string', required: true, params: {} } },
        make: ({ name }, _owner, doc) => {
            const icon = (document ?? doc).createElementNS('http://www.w3.org/2000/svg', 'svg');
            icon.setAttribute('class', `${prefix}${name}`);
            return { node: icon as unknown as Node };
        },
    };
}
