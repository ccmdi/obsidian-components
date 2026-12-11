import { Source, SourceError, Span } from './source';
import { Attribute, tokenize } from './tokenizer';

export type MarkupNode =
    | MarkupElement
    | { kind: 'text'; id: number; text: string; span: Span; verbatim?: true }
    | { kind: 'expression'; id: number; text: string; span: Span };
export interface MarkupElement {
    kind: 'element';
    id: number;
    name: string;
    nameSpan: Span;
    span: Span;
    openEnd: number;
    closeStart: number;
    selfClosing: boolean;
    attributes: Attribute[];
    children: MarkupNode[];
}
export interface MarkupDocument {
    source: Source;
    children: MarkupNode[];
}

/** Iterative nesting; source identities are deterministic IDs, not copied ancestor paths. */
export function parseMarkup(source: Source): MarkupDocument {
    const document: MarkupDocument = { source, children: [] };
    const stack: MarkupElement[] = [];
    let id = 0;
    for (const token of tokenize(source)) {
        if (token.kind === 'comment') continue;
        const children = stack.length ? stack[stack.length - 1].children : document.children;
        if (token.kind === 'close') {
            const current = stack.pop();
            if (!current || current.name !== token.name)
                throw new SourceError(
                    source,
                    token.span,
                    current
                        ? `Expected </${current.name}> for <${current.name}> at offset ${current.span.start}, got </${token.name}>`
                        : `Unexpected </${token.name}>`,
                    current ? [current.nameSpan] : [],
                );
            current.closeStart = token.span.start;
            current.span.end = token.span.end;
        } else if (token.kind === 'open') {
            const node: MarkupElement = {
                kind: 'element',
                id: id++,
                name: token.name,
                nameSpan: token.nameSpan,
                span: { ...token.span },
                openEnd: token.span.end,
                closeStart: token.span.end,
                selfClosing: token.selfClosing,
                attributes: token.attributes,
                children: [],
            };
            children.push(node);
            if (!token.selfClosing) stack.push(node);
        } else children.push({ ...token, id: id++ });
    }
    if (stack.length) {
        const node = stack[stack.length - 1];
        throw new SourceError(source, node.nameSpan, `Missing </${node.name}>`);
    }
    return document;
}

export function findElement(document: MarkupDocument, id: number): MarkupElement | undefined {
    const queue = [...document.children];
    while (queue.length) {
        const node = queue.pop()!;
        if (node.kind !== 'element') continue;
        if (node.id === id) return node;
        for (const child of node.children) queue.push(child);
    }
    return undefined;
}
