import { changedAt } from '../kernel/cell';
import { equal, filled, pure } from '../pure';
import { Closure } from '../view/model';
import { inlineTokens } from './inline';

export const items = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) throw new Error('Expected a list');
    return value;
};
/** A record's member by id, its dotted parts walked as a markup member read walks them. */
const member = (row: unknown, id: string): unknown =>
    id
        .split('.')
        .reduce<unknown>(
            (current, part) => (current == null ? undefined : (current as Record<string, unknown>)[part]),
            row,
        );
/** A value as the text compared and searched: absent reads as no text. */
const label = (value: unknown): string => (value == null ? '' : String(value));
const texts = (value: unknown): string[] =>
    value == null ? [] : Array.isArray(value) ? value.map(String) : [String(value)];
const position = (list: unknown[], index: unknown): number => {
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= list.length)
        throw new Error(`No item at position ${String(index)}`);
    return index as number;
};
const descending = (a: unknown, b: unknown): number => {
    const an = Number(a),
        bn = Number(b);
    return !isNaN(an) && !isNaN(bn) ? bn - an : String(b ?? '').localeCompare(String(a ?? ''));
};

const fieldOrder = (a: unknown, b: unknown, fields: unknown[]): number => {
    for (const id of fields) {
        const order = descending(member(a, String(id)), member(b, String(id)));
        if (order) return order;
    }
    return 0;
};

export const values = {
    dirname: pure(['path'], ({ path }) => String(path).split('/').slice(0, -1).join('/')),
    basename: pure(
        ['path'],
        ({ path }) =>
            String(path)
                .split('/')
                .pop()
                ?.replace(/\.[^.]+$/, '') ?? '',
    ),
    list: pure(['value'], ({ value }) => (value == null ? [] : Array.isArray(value) ? value : [value])),
    /** A list of the values given in turn. */
    array: pure([], ({ values }) => values, 'values'),
    join: pure(['items', 'separator'], ({ items: list, separator }) => items(list).join(String(separator))),
    /** The items as numbers added up, or with a field the member each record reads as; what does not read as a number adds nothing. */
    sum: pure(['items', 'field'], ({ items: list, field: id }) =>
        items(list).reduce<number>(
            (total, item) => total + (parseFloat((id == null ? item : member(item, String(id))) as string) || 0),
            0,
        ),
    ),
    /** Records by their fields in turn, largest first: numerically when both values read as numbers, otherwise as text. */
    sortDescending: pure(
        ['items'],
        ({ items: list, fields }) => [...items(list)].sort((a, b) => fieldOrder(a, b, fields as unknown[])),
        'fields',
    ),
    /** The texts one member of the records reads as, each once in first-seen order, blanks left out. */
    distinct: pure(['items', 'field'], ({ items: list, field: id }) =>
        [...new Set(items(list).map(row => label(member(row, String(id)))))].filter(Boolean),
    ),
    /** Whether a value's text matches a regular expression, ignoring case. */
    matches: pure(['value', 'pattern'], ({ value, pattern }) => new RegExp(String(pattern), 'i').test(label(value))),
    /** The records whose member's text matches a regular expression, ignoring case. */
    matching: pure(['items', 'field', 'pattern'], ({ items: list, field: id, pattern }) => {
        const expression = new RegExp(String(pattern), 'i');
        return items(list).filter(row => expression.test(label(member(row, String(id)))));
    }),
    /** The item at a position, counted from 0; null past either end. */
    at: pure(['items', 'index'], ({ items: list, index }) => items(list)[Number(index)] ?? null),
    /** The item a text picks: a hash of the text over the list's length, so the same text always picks the same item of the same list; null from none. */
    pick: pure(['items', 'seed'], ({ items: list, seed }) => {
        const candidates = items(list);
        if (!candidates.length) return null;
        let hash = 0x811c9dc5;
        for (const unit of String(seed)) hash = Math.imul(hash ^ unit.codePointAt(0)!, 0x01000193);
        return candidates[(hash >>> 0) % candidates.length];
    }),
    /** The records whose member reads as the given text. */
    where: pure(['items', 'field', 'value'], ({ items: list, field: id, value }) =>
        items(list).filter(row => label(member(row, String(id))) === String(value)),
    ),
    /** The records every comma-separated term of the text appears in, ignoring case, within the texts of the members named by space-separated ids. */
    search: pure(['items', 'text', 'fields'], ({ items: list, text, fields }) => {
        const terms = label(text)
                .split(',')
                .map(term => term.trim().toLowerCase())
                .filter(Boolean),
            ids = String(fields).split(/\s+/).filter(Boolean);
        return items(list).filter(row => {
            const haystack = ids.flatMap(id => texts(member(row, id))).map(entry => entry.toLowerCase());
            return terms.every(term => haystack.some(entry => entry.includes(term)));
        });
    }),
    includes: pure(['items', 'value'], ({ items: list, value }) => items(list).some(item => equal(item, value))),
    append: pure(['items', 'value'], ({ items: list, value }) => [...items(list), value]),
    /** The items not starting with any of the comma-separated prefixes. */
    withoutPrefixes: pure(['items', 'prefixes'], ({ items: list, prefixes }) => {
        const hidden = String(prefixes)
            .split(',')
            .map(prefix => prefix.trim())
            .filter(Boolean);
        return items(list).filter(item => !hidden.some(prefix => String(item).startsWith(prefix)));
    }),
    capitalize: pure(['text'], ({ text }) => {
        const value = String(text);
        return value.charAt(0).toUpperCase() + value.slice(1);
    }),
    /** The last segment of a slash-separated path, kept whole. */
    leaf: pure(['path'], ({ path }) => String(path).split('/').pop()!),
    take: pure(['items', 'count'], ({ items: list, count }) => items(list).slice(0, Number(count))),
    /** The lists end to end. */
    concat: pure([], ({ lists }) => (lists as unknown[]).flatMap(items), 'lists'),
    /**
     * Each record answering one more member, the same value for all; every other member is read from the record when read,
     * so a lazy row stays lazy and records what is read from it.
     */
    labelled: pure(['items', 'name', 'value'], ({ items: list, name, value }) =>
        answering(list, String(name), () => value),
    ),
    /** The views a view is made of, one for each of its top-level views, each with the declarations they share. */
    parts: pure(['view'], ({ view }) => {
        if (!(view instanceof Closure) || view.sort !== 'view') throw new Error('parts requires a view');
        const declarations = view.body.filter(term => term.kind === 'read' || term.kind === 'let');
        return view.body
            .filter(term => !declarations.includes(term))
            .map(term => new Closure('view', [...declarations, term], view.env));
    }),
    /** A record of the keys and values given in turn. */
    record: pure(
        [],
        ({ pairs }) => {
            const list = pairs as unknown[];
            if (list.length % 2) throw new Error('record requires a value for each key');
            return Object.fromEntries(
                Array.from({ length: list.length / 2 }, (_, at) => [String(list[at * 2]), list[at * 2 + 1]]),
            );
        },
        'pairs',
    ),
    /** What a record holds under a key, read whole: null when it holds nothing there. */
    get: pure(['record', 'key'], ({ record, key }) =>
        Object.prototype.hasOwnProperty.call(record, String(key))
            ? (record as Record<string, unknown>)[String(key)]
            : null,
    ),
    /** The lists a record holds under the keys, in the keys' order, end to end; a key it holds nothing under adds nothing. */
    gather: pure(['record', 'keys'], ({ record, keys }) =>
        items(keys).flatMap(key =>
            typeof key === 'string' && Object.prototype.hasOwnProperty.call(record, key)
                ? items((record as Record<string, unknown>)[key])
                : [],
        ),
    ),
    /** The member each record reads as, in order. */
    pluck: pure(['items', 'field'], ({ items: list, field: id }) => items(list).map(row => member(row, String(id)))),
    /** The lists end to end; an absent list adds nothing. */
    flatten: pure(['lists'], ({ lists }) => items(lists).flatMap(list => (list == null ? [] : items(list)))),
    /** The first record of each text one member reads as. */
    unique: pure(['items', 'field'], ({ items: list, field: id }) => {
        const seen = new Set<string>();
        return items(list).filter(row => {
            const text = label(member(row, String(id)));
            return !seen.has(text) && !!seen.add(text);
        });
    }),
    /** Each record followed by the records its member holds, and theirs in turn, depth first. */
    depthFirst: pure(['items', 'field'], ({ items: list, field: id }) => {
        const walk = (rows: unknown[]): unknown[] =>
            rows.flatMap(row => {
                const held = member(row, String(id));
                return [row, ...(held == null ? [] : walk(items(held)))];
            });
        return walk(items(list));
    }),
    /**
     * Each record as a count tallies it: its `path` and `name`, its weight (1, or with a field the number that member reads as)
     * and its label (the name, with a field the name and weight); a record weighing nothing is left out.
     */
    weigh: pure(['items', 'field'], ({ items: list, field: id }) =>
        items(list)
            .map(row => {
                const name = label(member(row, 'name')),
                    weight = id == null ? 1 : Number(member(row, String(id))) || 0;
                return { path: member(row, 'path'), name, weight, label: id == null ? name : `${name} - ${weight}` };
            })
            .filter(entry => entry.weight > 0),
    ),
    /** The value a key has in comma-separated `key:value` pairs, each split at its last colon, the last pair of a key winning; null when it has none. */
    keyed: pure(['text', 'key'], ({ text, key }) => {
        let found: string | null = null;
        for (const pair of label(text).split(',')) {
            const at = pair.lastIndexOf(':'),
                name = pair.slice(0, at).trim(),
                value = pair.slice(at + 1).trim();
            if (at !== -1 && name && value && name === String(key)) found = value;
        }
        return found;
    }),
    /** Display text, or null when blank: what one interpolated part contributes. */
    text: pure(['value'], ({ value }) => filled(value)),
    /** The display text of the parts end to end, a blank part adding none: a template as it fills with values missing. */
    fill: pure([], ({ parts }) => (parts as unknown[]).map(part => filled(part) ?? '').join(''), 'parts'),
    trim: pure(['text'], ({ text }) => label(text).trim()),
    /** Entered text as the value it spells: a plain decimal as a number, any other text trimmed. */
    parsed: pure(['text'], ({ text }) => {
        const trimmed = label(text).trim();
        return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
    }),
    /** One number as a percentage of another, each as JavaScript's Number reads it; null when the part reads as no number or the whole is not above 0. */
    percentOf: pure(['part', 'whole'], ({ part, whole }) => {
        const [share, total] = [Number(part), Number(whole)];
        return Number.isNaN(share) || !(total > 0) ? null : (share / total) * 100;
    }),
    /** Class names joined with spaces; anything but non-empty text is left out. */
    classes: pure(
        [],
        ({ names }) => (names as unknown[]).filter(name => typeof name === 'string' && name !== '').join(' '),
        'names',
    ),
    /** A CSS url() quoting an address in single quotes, or null without one. */
    cssUrl: pure(['value'], ({ value }) =>
        value == null ? null : `url('${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}')`,
    ),
    /** Fixed decimal places with trailing fractional zeros dropped: 2.50 reads 2.5, 3.00 reads 3. */
    decimal: pure(['value', 'places'], ({ value, places }) =>
        Number(value)
            .toFixed(Number(places))
            .replace(/(\.\d*?)0+$/, '$1')
            .replace(/\.$/, ''),
    ),
    /** The singular of an English plural label: entries, boxes, items. */
    singular: pure(['word'], ({ word }) => {
        const text = String(word);
        if (text.endsWith('ies')) return text.slice(0, -3) + 'y';
        if (text.endsWith('es')) return text.slice(0, -2);
        if (text.endsWith('s')) return text.slice(0, -1);
        return text;
    }),
    /** Text with every match of a regular expression replaced by the given text, taken as it is. */
    replace: pure(['text', 'pattern', 'replacement'], ({ text, pattern, replacement }) =>
        label(text).replace(new RegExp(String(pattern), 'g'), () => label(replacement)),
    ),
    /** A value as JSON text: a text as a double-quoted string literal. */
    json: pure(['value'], ({ value }) => JSON.stringify(value)),
    /** Text as the runs of inline markdown it reads as. */
    inlineTokens: pure(['text'], ({ text }) => inlineTokens(label(text))),
    /** A copy of a list or record with the value at a path of item positions and member names replaced; everything off the path is the same value. */
    setIn: pure(
        ['target', 'value'],
        ({ target, value, path }) => changedAt(target, path as unknown[], () => value),
        'path',
    ),
    /** A copy of a list without the item at a position. */
    removeAt: pure(['items', 'index'], ({ items: list, index }) => {
        const all = items(list),
            at = position(all, index);
        return all.filter((_, other) => other !== at);
    }),
    /** The position of the first item equal to the value, or -1. */
    indexOf: pure(['items', 'value'], ({ items: list, value }) => items(list).findIndex(item => equal(item, value))),
    /** A number with exactly this many decimal places. */
    fixed: pure(['value', 'places'], ({ value, places }) => Number(value).toFixed(Number(places))),
    /** The whole numbers from the start up to, not including, the end. */
    range: pure(['start', 'end'], ({ start, end }) => {
        const [from, to] = [Number(start), Number(end)];
        if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('range requires whole numbers');
        return Array.from({ length: Math.max(0, to - from) }, (_, at) => from + at);
    }),
    /** What is left of a number divided by another, with the sign of the number. */
    remainder: pure(['value', 'divisor'], ({ value, divisor }) => Number(value) % Number(divisor)),
    /** The digits of a whole number in a base, most significant first, with zeros in front up to a width. */
    digits: pure(['value', 'base', 'width'], ({ value, base, width }) => {
        if (!Number.isInteger(value) || (value as number) < 0)
            throw new Error('digits requires a whole number that is not negative');
        return Number(value)
            .toString(Number(base))
            .padStart(Number(width ?? 1), '0')
            .split('')
            .map(digit => parseInt(digit, Number(base)));
    }),
    /** Bits drawn from a seed, 0 or 1 each: the same seed always draws the same bits. */
    bits: pure(['seed', 'count'], ({ seed, count }) => {
        let state = Number(seed) >>> 0;
        return Array.from({ length: Number(count) }, () => {
            state = (state + 0x6d2b79f5) >>> 0;
            let mixed = Math.imul(state ^ (state >>> 15), state | 1);
            mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
            return ((mixed ^ (mixed >>> 14)) >>> 0) >>> 31;
        });
    }),
    /** The items last to first. */
    reversed: pure(['items'], ({ items: list }) => [...items(list)].reverse()),
    /** Records from delimited text: rows split at one separator, cells at another, each cell trimmed and named in turn; a missing cell is absent. */
    records: pure(
        ['text', 'rows', 'cells'],
        ({ text, rows, cells, names }) =>
            label(text)
                .split(String(rows))
                .map(row => {
                    const parts = row.trim().split(String(cells));
                    return Object.fromEntries(
                        (names as unknown[]).map((name, at) => [String(name), parts[at]?.trim()]),
                    );
                }),
        'names',
    ),
    /** The records whose member's text is none of the values. */
    except: pure(['items', 'field', 'values'], ({ items: list, field: id, values: excluded }) => {
        const texts = items(excluded).map(label);
        return items(list).filter(row => !texts.includes(label(member(row, String(id)))));
    }),
    /** Each record answering one more member: the text another member reads as, in lower case with each run of white space a hyphen. */
    slugged: pure(['items', 'name', 'field'], ({ items: list, name, field: id }) =>
        answering(list, String(name), row => {
            const value = member(row, String(id));
            return value == null ? value : String(value).toLowerCase().replace(/\s+/g, '-');
        }),
    ),
    /** Each record answering one more member: the first of the members that is not blank, else a value. */
    defaulted: pure(['items', 'name', 'fields', 'value'], ({ items: list, name, fields, value }) =>
        answering(list, String(name), row => firstFilled(row, items(fields)) ?? value),
    ),
    /** What a record holds at a dotted path of member ids, read as a markup member read reads it. */
    member: pure(['record', 'path'], ({ record, path }) => member(record, String(path))),
    /** Records by their fields in turn, smallest first: the order `sortDescending` puts them in, reversed. */
    sortAscending: pure(
        ['items'],
        ({ items: list, fields }) => [...items(list)].sort((a, b) => fieldOrder(b, a, fields as unknown[])),
        'fields',
    ),
    /**
     * The records in groups by the text their `by` member reads as, first seen first, blank texts left out: each group `{ key, items }`
     * with the aggregates of the numbers its records' `of` member holds, `count` and `sum`, and `mean`, `median`, `high` and `low`, null without one.
     */
    group: pure(['items', 'by', 'of'], ({ items: list, by, of }) => {
        const groups = new Map<string, unknown[]>();
        for (const row of items(list)) {
            const key = label(member(row, String(by)));
            if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
        }
        return [...groups].map(([key, rows]) => ({
            key,
            items: rows,
            ...aggregates(
                rows
                    .map(row => member(row, String(of)))
                    .filter((value): value is number => typeof value === 'number' && !Number.isNaN(value)),
            ),
        }));
    }),
    /** The markup type a value has, as an Arg names it: string, number, boolean, list, record, view or action; null when absent. */
    typeOf: pure(['value'], ({ value }) =>
        value == null
            ? null
            : Array.isArray(value)
              ? 'list'
              : value instanceof Closure
                ? value.sort
                : typeof value === 'object'
                  ? 'record'
                  : typeof value,
    ),
    /** Each record as a record of the shape's names, each read at the first of its dotted paths, one or a list, that holds a value; null where none does. */
    select: pure(['items', 'shape'], ({ items: list, shape }) =>
        items(list).map(row =>
            Object.fromEntries(
                Object.entries(shape as Record<string, unknown>).map(([name, paths]) => [
                    name,
                    firstFilled(row, Array.isArray(paths) ? paths : [paths]) ?? null,
                ]),
            ),
        ),
    ),
    /** The records none of whose texts a member holds, one or a list, contains the text, matched as written. */
    excluding: pure(['items', 'field', 'text'], ({ items: list, field: id, text }) =>
        items(list).filter(row => !texts(member(row, String(id))).some(entry => entry.includes(label(text)))),
    ),
    /** Each record's text from a template: every `{id}` in it the text the record's member of that dotted id reads as. */
    templated: pure(['items', 'template'], ({ items: list, template }) =>
        items(list).map(row => label(template).replace(/\{([\w.]+)\}/g, (_, id: string) => label(member(row, id)))),
    ),
    /** Text as a regular expression matching exactly that text. */
    escapeRegExp: pure(['text'], ({ text }) => label(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    uppercase: pure(['text'], ({ text }) => label(text).toUpperCase()),
    /** A value as JavaScript's Number reads it, where an empty text and null read as 0; null when it reads as no number. */
    toNumber: pure(['value'], ({ value }) => {
        const number = Number(value);
        return Number.isNaN(number) ? null : number;
    }),
    /** The items in a new order, given as the former position of each in its new place; every position once. */
    arranged: pure(['items', 'order'], ({ items: list, order }) => {
        const all = items(list),
            positions = items(order).map(at => position(all, at));
        if (positions.length !== all.length || new Set(positions).size !== all.length)
            throw new Error('An order names every position once');
        return positions.map(at => all[at]);
    }),
};
/** The aggregates of a list of numbers. */
function aggregates(numbers: number[]) {
    const sorted = [...numbers].sort((a, b) => a - b),
        sum = numbers.reduce((total, value) => total + value, 0),
        middle = Math.floor(sorted.length / 2);
    if (!sorted.length) return { count: 0, sum, mean: null, median: null, high: null, low: null };
    return {
        count: numbers.length,
        sum,
        mean: sum / numbers.length,
        median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
        high: sorted[sorted.length - 1],
        low: sorted[0],
    };
}

/** The first of a record's members at dotted paths that is not blank; undefined when every one is. */
function firstFilled(row: unknown, paths: unknown[]): unknown {
    for (const path of paths) {
        const value = member(row, String(path));
        if (filled(value) !== null) return value;
    }
    return undefined;
}

/** Records answering one more member, worked out from each when read, so a lazy row stays lazy and records what is read from it. */
function answering(list: unknown, name: string, compute: (row: unknown) => unknown): unknown[] {
    return items(list).map(row => {
        if (!row || typeof row !== 'object') throw new Error('Expected records');
        return new Proxy(row, { get: (target, key) => (key === name ? compute(target) : Reflect.get(target, key)) });
    });
}
