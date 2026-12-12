import { Source, Span } from './source';
import { Compiled } from '../expression';

export type Value =
    { kind: 'literal'; value: unknown; span: Span } | { kind: 'expression'; code: Compiled; span: Span };
interface Site {
    id: number;
    source: Source;
    span: Span;
}
export type Arguments = Record<string, Value>;
/** `omit` renders nothing where the element would be empty: no child, and no call inside it, renders content. */
export type Empty = 'keep' | 'omit';
/** How an element leaves when its view no longer renders it: it takes the class `leave` and stays where it is for `linger` ms before it goes. */
export interface Leave<C, M = C> {
    leave: C;
    linger: M;
}
export type Term = Site &
    (
        | { kind: 'native'; driver: string; props: Value }
        | { kind: 'text'; value: Value }
        | { kind: 'call'; name: string; args: Arguments; children: Term[]; dynamic?: { component: Value; args: Value } }
        | {
              kind: 'element';
              tag: string;
              props: Arguments;
              styles: Arguments;
              empty: Empty;
              children: Term[];
              leave?: Leave<Value>;
          }
        | { kind: 'host'; props: Arguments; styles: Arguments }
        | { kind: 'each'; items: Value; as: string; index: string; key: Value; children: Term[] }
        | { kind: 'choose'; when: Value; yes: Term[]; no: Term[] }
        | { kind: 'else'; children: Term[] }
        | { kind: 'state'; name: string; home: StateHome; children: Term[] }
        | { kind: 'boundary'; retain: Value; body: Term[]; pending?: Term[]; error?: Term[] }
        | { kind: 'slot'; target: { kind: 'arg'; name: string } | { kind: 'view'; value: Value }; args: Arguments }
        | { kind: 'template'; name: string; children: Term[] }
        | { kind: 'on'; event: string; when?: Value; prevent: boolean; children: Term[] }
        | {
              kind: 'invoke';
              target: { kind: 'action'; value: Value } | { kind: 'command'; name: string; args: Arguments };
          }
        | { kind: 'then'; as: string }
        | { kind: 'read'; name: string; resource: string; args: Arguments }
        | { kind: 'let'; name: string; value: Value }
    );
/** A `verbatim` Arg takes its call's children as the text they spell, raw sections as written. */
export type ArgType = 'string' | 'number' | 'boolean' | 'record' | 'list' | 'action' | 'view' | 'any' | 'verbatim';
/** Where a State's value lives: a cell of the block, from its initial value; or a Location, given the initial value once while it is empty. */
export type StateHome = { kind: 'cell'; initial: Value } | { kind: 'location'; handle: Value; initial?: Value };
export type ArgDefault = { kind: 'value'; value: Value } | { kind: 'view' | 'action'; body: Term[] };
/**
 * `params` are what a view Arg's Slot passes to its content, declared once here and read by name in the caller's template; `description` is the help
 * the arguments form shows under its field.
 */
export interface Arg {
    type: string;
    required: boolean;
    default?: ArgDefault;
    params: Record<string, string>;
    description?: string;
}
/**
 * What a person sees of a definition: `title` and `icon` name it in pickers and sidebar tabs, `description` is the line a picker shows under it. A
 * `part` is only placed inside other components, so the pickers leave it out.
 */
export interface Definition {
    id: string;
    args: Record<string, Arg>;
    body: Term[];
    source: Source;
    imports: Record<string, string>;
    preset?: string;
    bindings?: Record<string, Value>;
    description?: string;
    title?: string;
    icon?: string;
    part?: true;
}
export interface Program {
    source: Source;
    body: Term[];
    definitions: Definition[];
    imports: Record<string, string>;
}
