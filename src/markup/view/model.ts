import { Arg, Leave, Term } from '../authoring/terms';
import type { Expansion } from './expansion';
import { Lifetime } from '../kernel/lifetime';

/** `slots` are the parameters each view Arg of the enclosing definition declares for its Slot. */
export interface Environment {
    vars: Record<string, unknown>;
    imports: Record<string, string>;
    namespace: string;
    expansion?: Expansion;
    slots?: Record<string, Record<string, string>>;
}
/** A lexical capability, not a recursively comparable data record. */
export class Closure {
    constructor(
        readonly sort: 'view' | 'action',
        readonly body: Term[],
        readonly env: Environment,
    ) {}
}
/**
 * A node a host makes at once from its call's arguments, for the document it is placed in where the call renders, with no wrapper; it lives as long as `owner`.
 * `anchor` is the element the call renders in, which a host may draw into as well, after what renders there.
 * `act` runs the call's action of a name, as its props hold it at the time.
 */
export interface NodeDriver {
    args: Record<string, Arg>;
    make(
        props: Record<string, unknown>,
        owner: Lifetime,
        doc: Document,
        anchor: HTMLElement,
        act: (name: string, event: Record<string, unknown>) => void,
    ): Made;
}
/**
 * A made node, null placing none; `update` brings it to new arguments in place, and one without it is made again when they change.
 * A node that holds its call's content names the layer that content renders in, under a parent inside the node, placed after each commit.
 */
export interface Made {
    readonly node: Node | null;
    update?(props: Record<string, unknown>): void;
    readonly content?: Layer;
}
/**
 * A layer a host opens for the element a call renders in, its anchor: the call's content renders under `parent` instead of in place,
 * and `place` lays it out after each commit. `act` runs the call's action of a name, as its props hold it at the time.
 */
export interface LayerDriver {
    args: Record<string, Arg>;
    open(anchor: HTMLElement, owner: Lifetime, act: (name: string, event: Record<string, unknown>) => void): Layer;
}
export interface Layer {
    readonly parent: Node;
    place(content: HTMLElement | null, props: Record<string, unknown>): void;
}
export type Model =
    /** A node its driver makes and keeps up to date from the call's arguments, placed as it is, with the call's content rendered in the node's own layer. */
    | { kind: 'dom'; key: string; driver: NodeDriver; props: Record<string, unknown>; children: Model[] }
    /** Content rendered into a layer its driver opens against the element the call renders in; only an empty marker stays in place. */
    | { kind: 'layer'; key: string; driver: LayerDriver; props: Record<string, unknown>; children: Model[] }
    | { kind: 'text'; key: string; text: string }
    | {
          kind: 'element';
          key: string;
          tag: string;
          props: Record<string, unknown>;
          styles: Record<string, unknown>;
          children: Model[];
          actions: Record<string, Closure>;
          prevent: string[];
          origin: Term;
          leave?: Leave<string, number>;
      }
    | { kind: 'host'; key: string; props: Record<string, unknown>; styles: Record<string, unknown> }
    | { kind: 'boundary'; key: string; status: 'ready' | 'pending' | 'failed'; children: Model[]; retain: boolean };
export interface ActionInvocation {
    term: Term;
    env: Environment;
}
export function empty(sort: Closure['sort'], env: Environment): Closure {
    return new Closure(sort, [], env);
}
/** Whether models put a node with content into their parent: host declarations, layers and empty text do not. */
export function rendersContent(models: Model[]): boolean {
    return models.some(model =>
        model.kind === 'text'
            ? model.text !== ''
            : model.kind === 'boundary'
              ? rendersContent(model.children)
              : model.kind !== 'host' && model.kind !== 'layer',
    );
}
