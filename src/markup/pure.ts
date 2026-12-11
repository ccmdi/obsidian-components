import { same } from './kernel/cell';
/** A brace-expression function: named parameters receive its positional arguments in order, `rest` the remainder. */
export interface PureFunction {
    parameters: string[];
    rest?: string;
    invoke(args: Record<string, unknown>): unknown;
}
export const pure = (parameters: string[], invoke: PureFunction['invoke'], rest?: string): PureFunction => ({
    parameters,
    invoke,
    rest,
});
export function positional(fn: PureFunction, values: unknown[]): unknown {
    if (!fn.rest && values.length > fn.parameters.length) throw new Error('Too many function arguments');
    return fn.invoke({
        ...Object.fromEntries(fn.parameters.map((name, i) => [name, values[i]])),
        ...(fn.rest ? { [fn.rest]: values.slice(fn.parameters.length) } : {}),
    });
}
export function number(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        const n = parseFloat(value);
        return Number.isNaN(n) ? 0 : n;
    }
    return typeof value === 'boolean' ? Number(value) : 0;
}
/** A value as display text; blank values (null, undefined, the empty string and NaN) have none. */
export const filled = (value: unknown): string | null =>
    value == null || value === '' || Number.isNaN(value) ? null : String(value);
/** Markup equality: null and undefined are one absent value; everything else is strict. */
export const equal = (a: unknown, b: unknown): boolean => (a == null ? b == null : same(a, b));
const unit = (suffix: string) =>
    pure(['value'], ({ value }) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${suffix} requires a finite number`);
        return `${value}${suffix}`;
    });
const spread = (items: unknown[]) => (items.length === 1 && Array.isArray(items[0]) ? (items[0] as unknown[]) : items);
export const pureFunctions: Record<string, PureFunction> = {
    px: unit('px'),
    percent: unit('%'),
    round: pure(['value'], ({ value }) => Math.round(number(value))),
    ceil: pure(['value'], ({ value }) => Math.ceil(number(value))),
    floor: pure(['value'], ({ value }) => Math.floor(number(value))),
    abs: pure(['value'], ({ value }) => Math.abs(number(value))),
    min: pure([], ({ items }) => Math.min(...spread(items as unknown[]).map(number)), 'items'),
    max: pure([], ({ items }) => Math.max(...spread(items as unknown[]).map(number)), 'items'),
    sin: pure(['value'], ({ value }) => Math.sin(number(value))),
    cos: pure(['value'], ({ value }) => Math.cos(number(value))),
    radians: pure(['value'], ({ value }) => (number(value) * Math.PI) / 180),
    length: pure(['value'], ({ value }) => (Array.isArray(value) || typeof value === 'string' ? value.length : 0)),
    date: pure(['value'], ({ value }) => {
        if (value == null || value === '') return '';
        const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
        const d = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date(String(value));
        return isNaN(d.getTime())
            ? ''
            : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }),
};
