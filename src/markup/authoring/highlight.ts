import { ExpressionToken, tokenizeExpression } from '../expression';
import { SourceError, Span } from './source';
import { Attribute, tokenize, Token } from './tokenizer';

/** A stretch of component source as a code highlighter colours it: a Prism token type, or text written in another language. */
export type Highlight = { from: number; to: number; type: string } | { from: number; to: number; language: string };

/**
 * Component source as the markup tokenizer reads it. Where the tokenizer refuses the text, it stays plain up to the next `<`, where reading
 * starts again, so a half-typed tag leaves the rest coloured.
 */
export function highlight(text: string): Highlight[] {
    const out: Highlight[] = [];
    let at = 0;
    while (at < text.length) {
        const rest = text.slice(at),
            shift = (h: Highlight): Highlight => ({ ...h, from: h.from + at, to: h.to + at });
        try {
            for (const token of tokenize({ path: '', text: rest })) out.push(...ofToken(rest, token).map(shift));
            break;
        } catch (error) {
            if (!(error instanceof SourceError)) throw error;
            const next = text.indexOf('<', at + error.span.start + 1);
            at = next < 0 ? text.length : next;
        }
    }
    return out;
}

const stretch = (from: number, to: number, type: string): Highlight[] => (from < to ? [{ from, to, type }] : []);

function ofToken(text: string, token: Token): Highlight[] {
    const { start, end } = token.span;
    switch (token.kind) {
        case 'comment':
            return stretch(start, end, 'comment');
        case 'expression':
            return expression(text, token.span);
        case 'text':
            return token.verbatim ? raw(text, token.span) : entities(text, token.span);
        case 'close':
            return [
                ...stretch(start, start + 2, 'punctuation'),
                ...named(text, { start: start + 2, end: start + 2 + token.name.length }, 'tag'),
                ...stretch(end - 1, end, 'punctuation'),
            ];
        case 'open':
            return [
                ...stretch(start, start + 1, 'punctuation'),
                ...named(text, token.nameSpan, 'tag'),
                ...token.attributes.flatMap(attribute => ofAttribute(text, attribute)),
                ...stretch(end - (token.selfClosing ? 2 : 1), end, 'punctuation'),
            ];
    }
}

/** A tag or attribute name, its namespace (`html:`, `css:`, `let:`) apart, the way Prism's markup grammar splits one. */
function named(text: string, span: Span, type: string): Highlight[] {
    const colon = text.slice(span.start, span.end).indexOf(':') + 1;
    return [...stretch(span.start, span.start + colon, 'namespace'), ...stretch(span.start + colon, span.end, type)];
}

function ofAttribute(text: string, attribute: Attribute): Highlight[] {
    const { value } = attribute,
        equals = text.indexOf('=', attribute.nameSpan.end);
    const values = (): Highlight[] => {
        if (value.kind === 'expression') return expression(text, value.span);
        if (value.kind === 'literal') return stretch(value.span.start, value.span.end, 'attr-value');
        const out: Highlight[] = [];
        let at = value.span.start;
        for (const part of value.parts)
            if (part.kind === 'expression') {
                out.push(...stretch(at, part.span.start, 'attr-value'), ...expression(text, part.span));
                at = part.span.end;
            }
        return [...out, ...stretch(at, value.span.end, 'attr-value')];
    };
    return [
        ...named(text, attribute.nameSpan, 'attr-name'),
        ...stretch(equals, equals + 1, 'punctuation'),
        ...values(),
    ];
}

/** A brace expression, braces included. An expression the lexer refuses keeps what it read before the refusal. */
function expression(text: string, span: Span): Highlight[] {
    const inner = span.start + 1,
        tokens: ExpressionToken[] = [];
    try {
        for (const token of tokenizeExpression(text.slice(inner, span.end - 1))) tokens.push(token);
    } catch {}
    return [
        ...stretch(span.start, inner, 'punctuation'),
        ...tokens.flatMap((token, i) => {
            const type = expressionType(token, tokens[i + 1]);
            return type ? stretch(inner + token.span.start, inner + token.span.end, type) : [];
        }),
        ...stretch(span.end - 1, span.end, 'punctuation'),
    ];
}

function expressionType(token: ExpressionToken, next: ExpressionToken | undefined): string | undefined {
    switch (token.type) {
        case 'string':
        case 'number':
            return token.type;
        case 'op':
            return ['(', ')', ','].includes(token.value) ? 'punctuation' : 'operator';
        case 'name':
            if (token.value === 'true' || token.value === 'false') return 'boolean';
            if (token.value === 'null' || token.value === 'if') return 'keyword';
            return next?.type === 'op' && next.value === '(' ? 'function' : undefined;
    }
}

/** A raw section: its delimiters, and its text in the language its label names. */
function raw(text: string, span: Span): Highlight[] {
    const label = /<!\[([\w-]*)\[/y;
    label.lastIndex = span.start;
    const name = label.exec(text)![1],
        close = span.end - `]${name}]>`.length;
    return [
        ...stretch(span.start, label.lastIndex, 'punctuation'),
        ...(name && label.lastIndex < close
            ? [{ from: label.lastIndex, to: close, language: name.toLowerCase() }]
            : []),
        ...stretch(close, span.end, 'punctuation'),
    ];
}

function entities(text: string, span: Span): Highlight[] {
    return [...text.slice(span.start, span.end).matchAll(/&(?:#x[\da-f]+|#\d+|\w+);/gi)].flatMap(match =>
        stretch(span.start + match.index!, span.start + match.index! + match[0].length, 'entity'),
    );
}
