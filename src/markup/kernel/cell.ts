import { Lifetime } from './lifetime';
import { Location, Resource, Sink } from './resources';

/** A change to a value, or with a path to the part of it at those item positions and member names. */
export type Patch = {
    op: 'set' | 'increment' | 'toggle' | 'push' | 'pushUnique';
    value?: unknown;
    step?: number;
    path?: unknown[];
};
/** Whether a patch names the part it changes: it then holds over the later patches at a path its own Location took, where a patch of the whole value was worked out against one revision. */
export const partial = (patch: Patch): boolean => !!patch.path?.length;
/** An empty value is absent: null, undefined and the empty string. */
export const absent = (value: unknown): boolean => value == null || value === '';
/** A copy of a list or record with what sits at a path of item positions and member names changed; everything off the path is the same value. */
export function changedAt(target: unknown, path: readonly unknown[], change: (held: unknown) => unknown): unknown {
    if (!path.length) return change(target);
    const [step, ...rest] = path;
    if (Array.isArray(target)) {
        if (!Number.isInteger(step) || (step as number) < 0 || (step as number) >= target.length)
            throw new Error(`No item at position ${String(step)}`);
        return target.map((item, index) => (index === step ? changedAt(item, rest, change) : item));
    }
    if (!target || typeof target !== 'object') throw new Error(`No member ${String(step)} in ${String(target)}`);
    if (typeof step !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(step))
        throw new Error(`Invalid member name ${String(step)}`);
    const record = target as Record<string, unknown>;
    return { ...record, [step]: changedAt(record[step], rest, change) };
}
export function patchValue(before: unknown, patch: Patch): unknown {
    if (partial(patch)) return changedAt(before, patch.path!, held => patchValue(held, { ...patch, path: undefined }));
    const empty = absent(before);
    switch (patch.op) {
        case 'set':
            return patch.value;
        case 'toggle':
            if (Array.isArray(before)) throw new Error('Cannot toggle a list');
            return !before;
        case 'increment': {
            if (Array.isArray(before)) throw new Error('Cannot increment a list');
            const base = empty ? 0 : typeof before === 'number' ? before : parseFloat(String(before));
            if (Number.isNaN(base)) throw new Error('Cannot increment a value that is not a number');
            return base + Number(patch.step ?? patch.value ?? 1);
        }
        case 'push':
            return [...(Array.isArray(before) ? before : empty ? [] : [before]), patch.value];
        case 'pushUnique': {
            const list = Array.isArray(before) ? before : empty ? [] : [before];
            return list.some(v => same(v, patch.value)) ? list : [...list, patch.value];
        }
        default:
            throw new Error('Unknown patch operation');
    }
}
/** Value equality, not HTML equality. Capabilities/functions compare by identity. */
export function same(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (!Array.isArray(a) && Object.getPrototypeOf(a) !== Object.prototype && Object.getPrototypeOf(a) !== null)
        return false;
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]))
    );
}
/** A commit refused because its Location changed since the revision it was read at. */
export class Conflict extends Error {}
/** A Location as read at one revision, with the value it held then. */
export interface Handle {
    location: Location<unknown, Patch>;
    revision: number;
    value: unknown;
}
export class Cell<T = unknown> implements Location<T, Patch> {
    private sinks = new Set<Sink<T>>();
    revision = 0;
    /** The revision of the last change that was not a patch at a path. */
    protected whole = 0;
    readonly read: Resource<void, T> = {
        key: () => '',
        equal: same,
        open: (_input, sink, lifetime: Lifetime) => {
            this.sinks.add(sink);
            lifetime.own(() => this.sinks.delete(sink));
            sink.ready(this.value);
        },
    };
    constructor(public value: T) {}
    set(value: T): void {
        if (this.publish(value)) this.whole = this.revision;
    }
    protected publish(value: T): boolean {
        if (same(this.value, value)) return false;
        this.value = value;
        this.revision++;
        for (const sink of this.sinks) sink.ready(value);
        return true;
    }
    handle(): Handle {
        return { location: this, revision: this.revision, value: this.value };
    }
    async commit(expected: number, patch: Patch): Promise<number> {
        if (partial(patch) ? expected < this.whole : expected !== this.revision)
            throw new Conflict('Location changed; retry from its current value');
        const next = patchValue(this.value, patch) as T;
        if (partial(patch)) this.publish(next);
        else this.set(next);
        return this.revision;
    }
}
