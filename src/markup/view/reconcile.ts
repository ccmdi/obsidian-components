import { same } from '../kernel/cell';
import { Lifetime } from '../kernel/lifetime';
import { Leave } from '../authoring/terms';
import { Closure, Layer, Made, Model } from './model';
import { nativeTag, domProperty, cssProperty } from './dom-policy';
import { HostBinding } from './host-binding';

/** A host-made node's arguments as it is brought up to date with: a view or action by whether it is empty alone, since the node acts on its call's current one. */
const nodeArguments = (props: Record<string, unknown>) =>
    Object.fromEntries(
        Object.entries(props).map(([name, value]) => [
            name,
            value instanceof Closure ? [value.sort, value.body.length > 0] : value,
        ]),
    );
const sameArguments = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    same(nodeArguments(a), nodeArguments(b));

/** Events whose default a handler replaces: a drop or submit always, a click, press or key once the handler acts; any event whose On says `default="prevent"`. */
const cancels: Record<string, 'always' | 'handled'> = {
    dragover: 'always',
    drop: 'always',
    submit: 'always',
    click: 'handled',
    mousedown: 'handled',
    auxclick: 'handled',
    contextmenu: 'handled',
    keydown: 'handled',
};
const markers = new WeakMap<Node, Fragment>();
/** The sibling run between two markers: calls, natives and boundaries render into their parent without a wrapper. */
export class Fragment {
    readonly start: Comment;
    readonly end: Comment;
    constructor(doc: Document) {
        this.start = doc.createComment('');
        this.end = doc.createComment('');
        markers.set(this.start, this);
        markers.set(this.end, this);
        doc.createDocumentFragment().append(this.start, this.end);
    }
    nodes(): Node[] {
        const nodes: Node[] = [this.start];
        for (let node: Node = this.start; node !== this.end;) nodes.push((node = node.nextSibling!));
        return nodes;
    }
    element(): Element | null {
        for (let node = this.start.nextSibling; node && node !== this.end; node = node.nextSibling)
            if (node.nodeType === 1) return node as Element;
        return null;
    }
    /** Fragments around a node, innermost first. */
    static around(node: Node | null, root: Node): Fragment[] {
        const found: Fragment[] = [];
        for (; node && node !== root; node = node.parentNode) {
            let closed = 0;
            for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
                const fragment = markers.get(sibling);
                if (!fragment) continue;
                if (sibling === fragment.end) closed++;
                else if (closed) closed--;
                else found.push(fragment);
            }
        }
        return found;
    }
}
export type Target = Element | Fragment;
/** The nearest HTML element laying out a target: what visibility and size observe. */
export function hostOf(target: Target): HTMLElement {
    let node: Node | null = target instanceof Fragment ? target.start.parentNode : target;
    while (node && (node as Element).namespaceURI !== 'http://www.w3.org/1999/xhtml') node = node.parentNode;
    if (!node) throw new Error('Fragment is not placed in an element');
    return node as HTMLElement;
}
interface NodeState {
    model: Model;
    node: Node;
    fragment?: Fragment;
    owner: Lifetime;
    children: NodeState[];
    fallback: NodeState[];
    ready: boolean;
    made?: Made;
    host?: HostBinding;
    layer?: { layer: Layer; fragment: Fragment };
    actions: Record<string, Closure>;
    listening: Set<string>;
}
export interface ReconcileHooks {
    /** True when the handler reached a command, so the event counts as handled. */
    action(closure: Closure, event: Record<string, unknown>): boolean;
}
const nodesOf = (state: NodeState): Node[] => state.fragment?.nodes() ?? [state.node];
const lastOf = (state: NodeState): Node => state.fragment?.end ?? state.node;
export class Reconciler {
    private nodes: NodeState[] = [];
    private doc: Document;
    /** Elements still in place after their view stopped rendering them, until they have lingered. */
    private lingering = new Set<Node>();
    constructor(
        private target: Target,
        private owner: Lifetime,
        private hooks: ReconcileHooks,
    ) {
        this.doc = (target instanceof Fragment ? target.start : target).ownerDocument!;
    }
    commit(models: Model[]): void {
        const work = [...models];
        while (work.length) {
            const model = work.pop()!;
            if (model.kind === 'element' || model.kind === 'host') {
                if (model.kind === 'element') nativeTag(model.tag);
                for (const [key, value] of Object.entries(model.props)) domProperty(key, value);
                for (const [key, value] of Object.entries(model.styles)) cssProperty(key, value);
            }
            if ('children' in model) for (const child of model.children) work.push(child);
        }
        this.nodes = this.patch(this.target, this.nodes, models);
    }
    /** New nodes are placed before they are filled, so a nested fragment always has its real parent. */
    private patch(target: Target, before: NodeState[], models: Model[]): NodeState[] {
        const old = new Map(before.map(state => [state.model.key, state])),
            rendered = new Set(models.map(model => model.key));
        // What goes is removed first, so a node that lingers keeps its place among the ones that stay.
        for (const [key, state] of old)
            if (!rendered.has(key)) {
                old.delete(key);
                this.remove(state);
            }
        const used = new Set<string>(),
            result: NodeState[] = [];
        const parent = target instanceof Fragment ? target.start.parentNode! : target;
        let cursor = this.past(target instanceof Fragment ? target.start.nextSibling : target.firstChild);
        for (const model of models) {
            if (used.has(model.key)) throw new Error(`Duplicate view key ${model.key}`);
            used.add(model.key);
            let state = old.get(model.key);
            if (
                state &&
                (state.model.kind !== model.kind ||
                    (model.kind === 'element' && state.model.kind === 'element' && model.tag !== state.model.tag) ||
                    (model.kind === 'dom' &&
                        state.model.kind === 'dom' &&
                        (model.driver !== state.model.driver ||
                            (!state.made!.update && !sameArguments(model.props, state.model.props)))) ||
                    (model.kind === 'layer' && state.model.kind === 'layer' && model.driver !== state.model.driver))
            ) {
                if (cursor === state.node) cursor = this.past(lastOf(state).nextSibling);
                this.remove(state);
                state = undefined;
            }
            old.delete(model.key);
            if (!state) state = this.create(model, target);
            if (state.node !== cursor) for (const node of nodesOf(state)) parent.insertBefore(node, cursor);
            cursor = this.past(lastOf(state).nextSibling);
            this.update(state, model);
            result.push(state);
        }
        return result;
    }
    private create(model: Model, target: Target): NodeState {
        const doc = this.doc;
        const owner = this.owner.child();
        let node: Node, fragment: Fragment | undefined, made: Made | undefined;
        if (model.kind === 'dom') {
            made = model.driver.make(
                model.props,
                owner,
                doc,
                hostOf(target),
                this.act(() => state),
            );
            node = made.node ?? doc.createComment('');
        } else if (model.kind === 'text') node = doc.createTextNode('');
        else if (model.kind === 'host' || model.kind === 'layer') node = doc.createComment('');
        else if (model.kind === 'element') {
            const [namespace, tag] = nativeTag(model.tag);
            node =
                namespace === 'svg' ? doc.createElementNS('http://www.w3.org/2000/svg', tag) : doc.createElement(tag);
        } else {
            fragment = new Fragment(doc);
            node = fragment.start;
        }
        const state: NodeState = {
            model,
            node,
            fragment,
            owner,
            made,
            children: [],
            fallback: [],
            ready: false,
            actions: {},
            listening: new Set(),
        };
        state.owner.own(() => {
            for (const node of nodesOf(state)) if (!this.lingers(node)) node.parentNode?.removeChild(node);
        });
        if (model.kind === 'host') {
            const host = (state.host = new HostBinding());
            state.owner.own(() => host.release());
        }
        return state;
    }
    private update(state: NodeState, model: Model): void {
        const old = state.ready ? state.model : undefined;
        if (model.kind === 'dom') {
            const made = state.made!;
            if (old?.kind === 'dom' && !sameArguments(old.props, model.props)) made.update!(model.props);
            if (made.content)
                this.fill(
                    state,
                    (state.layer ??= { layer: made.content, fragment: this.under(made.content.parent, state.owner) }),
                    model,
                );
            else if (model.children.length) throw new Error('This element holds no content');
        } else if (model.kind === 'text') {
            if (state.node.nodeValue !== model.text) state.node.nodeValue = model.text;
        } else if (model.kind === 'host') {
            state.host!.apply(state.node.parentNode as HTMLElement, model.props, model.styles);
        } else if (model.kind === 'layer') {
            this.fill(state, (state.layer ??= this.open(state, model)), model);
        } else if (model.kind === 'element') {
            const el = state.node as HTMLElement;
            const previous = old?.kind === 'element' ? old.props : {};
            for (const key of new Set([...Object.keys(previous), ...Object.keys(model.props)])) {
                const controlled = ['value', 'checked', 'disabled', 'selected', 'muted'].includes(key) && key in el;
                if (!controlled && Object.is(previous[key], model.props[key])) continue;
                const value = model.props[key];
                if (controlled) {
                    const next = value ?? (key === 'value' ? '' : false);
                    if (!Object.is(el[key], next)) el[key] = next;
                } else if (value == null || value === false) el.removeAttribute(key);
                else el.setAttribute(key, value === true ? '' : String(value));
            }
            const previousStyles = old?.kind === 'element' ? old.styles : {};
            const baseChanged = !Object.is(previous.style, model.props.style);
            for (const name of new Set([...Object.keys(previousStyles), ...Object.keys(model.styles)])) {
                const value = model.styles[name];
                if (!baseChanged && Object.is(previousStyles[name], value)) continue;
                if (value == null) el.style.removeProperty(name);
                else el.style.setProperty(name, String(value));
            }
            if (el.getAttribute('style') === '') el.removeAttribute('style');
            for (const name of Object.keys(model.actions))
                if (!state.listening.has(name)) {
                    const listener = (event: Event) => {
                        const action = state.actions[name];
                        if (!action) return;
                        event.stopPropagation();
                        const target = event.target as HTMLInputElement,
                            related = (event as MouseEvent).relatedTarget as Node | null | undefined;
                        const handled = this.hooks.action(action, {
                            value: target.type === 'number' ? target.valueAsNumber : target.value,
                            text: target.value,
                            checked: target.checked,
                            key: (event as KeyboardEvent).key,
                            button: (event as MouseEvent).button,
                            ctrlKey: (event as MouseEvent).ctrlKey,
                            metaKey: (event as MouseEvent).metaKey,
                            shiftKey: (event as MouseEvent).shiftKey,
                            relatedInside: !!related && el.contains(related),
                        });
                        const prevented = (state.model as Extract<Model, { kind: 'element' }>).prevent.includes(name);
                        if (prevented || cancels[name] === 'always' || (cancels[name] === 'handled' && handled))
                            event.preventDefault();
                    };
                    el.addEventListener(name, listener);
                    state.listening.add(name);
                    state.owner.own(() => el.removeEventListener(name, listener));
                }
            // Stable listeners dispatch the latest closure; an omitted handler leaves the event to its ancestors.
            state.actions = model.actions;
            state.children = this.patch(el, state.children, model.children);
        } else {
            const fragment = state.fragment!;
            if (model.status === 'ready') {
                for (const fallback of state.fallback) this.remove(fallback);
                state.fallback = [];
                state.children = this.patch(fragment, state.children, model.children);
            } else if (model.retain && state.children.length) {
                if (model.status === 'failed') state.fallback = this.patch(fragment, state.fallback, model.children);
            } else {
                for (const child of state.children) this.remove(child);
                state.children = [];
                state.fallback = this.patch(fragment, state.fallback, model.children);
            }
        }
        state.model = model;
        state.ready = true;
    }
    /** The layer of a placed layer model, opened against the element the call renders in. */
    private open(state: NodeState, model: Extract<Model, { kind: 'layer' }>): { layer: Layer; fragment: Fragment } {
        const layer = model.driver.open(
            hostOf(state.node.parentNode as Element),
            state.owner,
            this.act(() => state),
        );
        return { layer, fragment: this.under(layer.parent, state.owner) };
    }
    /** A fragment for a call's content at the end of a parent, until its owner goes. */
    private under(parent: Node, owner: Lifetime): Fragment {
        const fragment = new Fragment(this.doc);
        for (const marker of [fragment.start, fragment.end]) parent.insertBefore(marker, null);
        owner.own(() => {
            for (const node of fragment.nodes()) node.parentNode?.removeChild(node);
        });
        return fragment;
    }
    /** A call's content patched into its layer, then laid out there. */
    private fill(
        state: NodeState,
        { layer, fragment }: { layer: Layer; fragment: Fragment },
        model: Extract<Model, { kind: 'dom' | 'layer' }>,
    ): void {
        state.children = this.patch(fragment, state.children, model.children);
        layer.place(fragment.element() as HTMLElement | null, model.props);
    }
    /** What runs a call's action of a name, as its props hold it when a host-made node or layer acts. */
    private act(state: () => NodeState): (name: string, event: Record<string, unknown>) => void {
        return (name, event) => {
            const action = (state().model as Extract<Model, { kind: 'dom' | 'layer' }>).props[name];
            if (!(action instanceof Closure) || action.sort !== 'action')
                throw new Error(
                    `The ${state().model.kind === 'layer' ? 'layer' : 'element'} acts on ${name}, which its call has no action for`,
                );
            this.hooks.action(action, event);
        };
    }
    /** The first node from this one on that is not lingering: where the next rendered node goes. */
    private past(node: Node | null): Node | null {
        while (node && this.lingering.has(node)) node = node.nextSibling;
        return node;
    }
    /** Whether a node is, or is inside, an element that lingers. */
    private lingers(node: Node): boolean {
        for (let at: Node | null = node; at; at = at.parentNode) if (this.lingering.has(at)) return true;
        return false;
    }
    /** An element its view no longer renders takes its leaving class and stays where it is, inert, for its linger; the block going takes it at once. */
    private linger(node: Element, { leave, linger }: Leave<string, number>): void {
        if (this.lingers(node)) return;
        this.lingering.add(node);
        node.classList.add(leave);
        const timer = setTimeout(() => gone(), linger);
        const gone = this.owner.own(() => {
            clearTimeout(timer);
            this.lingering.delete(node);
            node.parentNode?.removeChild(node);
        });
    }
    private remove(state: NodeState): void {
        const model = state.model;
        if (model.kind === 'element' && model.leave && !this.owner.disposed)
            this.linger(state.node as Element, model.leave);
        for (const child of [...state.children, ...state.fallback]) this.remove(child);
        state.owner.dispose();
    }
}
