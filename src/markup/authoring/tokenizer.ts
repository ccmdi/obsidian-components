import { decodeEntities, Source, SourceError, Span } from './source';

export type InterpolationPart = { kind: 'text'; text: string } | { kind: 'expression'; text: string; span: Span };
export interface Attribute {
    name: string;
    span: Span;
    nameSpan: Span;
    value:
        | { kind: 'literal'; text: string; span: Span }
        | { kind: 'expression'; text: string; span: Span }
        | { kind: 'interpolation'; text: string; parts: InterpolationPart[]; span: Span };
}
/** `verbatim` text is a raw section's, taken as written. */
export type Token =
    | { kind: 'comment'; span: Span }
    | { kind: 'text'; text: string; span: Span; verbatim?: true }
    | { kind: 'expression'; text: string; span: Span }
    | { kind: 'close'; name: string; span: Span }
    | { kind: 'open'; name: string; nameSpan: Span; attributes: Attribute[]; selfClosing: boolean; span: Span };

/**
 * Small markup syntax, deliberately not browser HTML or JSX. A raw section `<![label[...]label]>` is text exactly as written, the label any run of
 * letters, digits, `_` and `-`, empty included, chosen so the text does not hold its closing sequence; a line break right after its opening
 * and one right before its closing belong to the delimiters. Tokens come one at a time, so a reader keeps those before a refusal.
 */
export function* tokenize(source: Source): Generator<Token> {
    const text = source.text;
    let at = 0,
        count = 0;
    const fail = (start: number, message: string): never => {
        throw new SourceError(source, { start, end: Math.max(start + 1, at) }, message);
    };
    const whitespace = () => {
        while (/\s/.test(text[at] ?? '') && at < text.length) at++;
    };
    const name = () => {
        const match = /^[A-Za-z_][\w:.-]*/.exec(text.slice(at));
        if (!match) fail(at, 'Expected a tag or attribute name');
        at += match![0].length;
        return match![0];
    };
    const expression = () => {
        const start = at++;
        let depth = 1,
            quote = '',
            escaped = false;
        while (at < text.length) {
            const c = text[at++];
            if (quote) {
                if (escaped) escaped = false;
                else if (c === '\\') escaped = true;
                else if (c === quote) quote = '';
            } else if (c === '"' || c === "'") quote = c;
            else if (c === '{') depth++;
            else if (c === '}' && --depth === 0)
                return { text: text.slice(start + 1, at - 1), span: { start, end: at } };
        }
        return fail(start, 'Unclosed expression');
    };
    if (text.length > 1_000_000) fail(0, 'Markup exceeds the source size budget');
    while (at < text.length) {
        if (count++ >= 100_000) fail(at, 'Markup exceeds the token budget');
        const start = at;
        if (text.startsWith('<!--', at)) {
            const end = text.indexOf('-->', at + 4);
            if (end < 0) fail(at, 'Unclosed comment');
            at = end + 3;
            yield { kind: 'comment', span: { start, end: at } };
            continue;
        }
        if (text.startsWith('<![', at)) {
            const label = /<!\[([\w-]*)\[/y;
            label.lastIndex = at;
            const opening = label.exec(text);
            if (!opening) fail(at, 'Expected a raw section: <![label[');
            const close = `]${opening![1]}]>`,
                end = text.indexOf(close, label.lastIndex);
            if (end < 0) fail(at, `Unclosed raw section; it ends at ${close}`);
            at = end + close.length;
            yield {
                kind: 'text',
                text: text
                    .slice(label.lastIndex, end)
                    .replace(/^\r?\n/, '')
                    .replace(/\r?\n$/, ''),
                span: { start, end: at },
                verbatim: true,
            };
            continue;
        }
        if (text[at] === '{') {
            yield { kind: 'expression', ...expression() };
            continue;
        }
        if (text[at] === '}') fail(at, 'Unexpected closing expression brace; use &#125; for literal text');
        if (text[at] !== '<') {
            while (at < text.length && text[at] !== '<' && text[at] !== '{' && text[at] !== '}') at++;
            yield {
                kind: 'text',
                text: decodeEntities(source, text.slice(start, at), start),
                span: { start, end: at },
            };
            continue;
        }
        at++;
        const closing = text[at] === '/';
        if (closing) at++;
        const nameStart = at,
            tag = name(),
            nameSpan = { start: nameStart, end: at };
        if (closing) {
            whitespace();
            if (text[at++] !== '>') fail(start, 'Closing tags cannot have attributes');
            yield { kind: 'close', name: tag, span: { start, end: at } };
            continue;
        }
        const attributes: Attribute[] = [],
            seen = new Set<string>();
        let selfClosing = false;
        while (true) {
            const before = at;
            whitespace();
            if (text.startsWith('/>', at)) {
                at += 2;
                selfClosing = true;
                break;
            }
            if (text[at] === '>') {
                at++;
                break;
            }
            if (at === text.length) fail(start, `Unclosed opening tag <${tag}>`);
            if (before === at) fail(at, 'Attributes must be separated by whitespace');
            const attrStart = at,
                attrName = name(),
                attrNameSpan = { start: attrStart, end: at };
            if (seen.has(attrName)) fail(attrStart, `Duplicate attribute ${attrName}`);
            seen.add(attrName);
            whitespace();
            if (text[at++] !== '=') fail(attrStart, `Attribute ${attrName} needs a quoted literal or brace expression`);
            whitespace();
            let value: Attribute['value'];
            if (text[at] === '{') value = { kind: 'expression', ...expression() };
            else {
                const quote = text[at],
                    valueStart = at++,
                    parts: InterpolationPart[] = [];
                if (quote !== '"' && quote !== "'") fail(valueStart, 'Expected a quoted literal or brace expression');
                let literalStart = at;
                const literal = () => {
                    if (at > literalStart)
                        parts.push({
                            kind: 'text',
                            text: decodeEntities(source, text.slice(literalStart, at), literalStart),
                        });
                };
                while (at < text.length && text[at] !== quote) {
                    if (text[at] === '{') {
                        literal();
                        parts.push({ kind: 'expression', ...expression() });
                        literalStart = at;
                    } else if (text[at] === '}')
                        fail(at, 'Unexpected closing expression brace; use &#125; for literal text');
                    else at++;
                }
                if (at === text.length) fail(valueStart, 'Unclosed attribute literal');
                literal();
                const raw = text.slice(valueStart + 1, at),
                    span = { start: valueStart, end: ++at };
                value = parts.some(part => part.kind === 'expression')
                    ? { kind: 'interpolation', text: raw, parts, span }
                    : { kind: 'literal', text: parts.map(part => part.text).join(''), span };
            }
            attributes.push({ name: attrName, nameSpan: attrNameSpan, span: { start: attrStart, end: at }, value });
        }
        yield { kind: 'open', name: tag, nameSpan, attributes, selfClosing, span: { start, end: at } };
    }
}
