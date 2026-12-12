import { findElement, parseMarkup } from './markup';
import { Source } from './source';
import { tokenize } from './tokenizer';
import { compileExpression } from '../expression';

export interface AttributeEdit {
    name: string;
    value: string | null;
}
/** Edits value spans only. A null edit deletes the attribute with the whitespace before it; a quoted empty string stays empty. */
export function patchAttributes(source: Source, nodeId: number, edits: AttributeEdit[]): string {
    const document = parseMarkup(source),
        node = findElement(document, nodeId);
    if (!node) throw new Error('This invocation cannot be located');
    const changes: { start: number; end: number; value: string }[] = [];
    const seen = new Set<string>();
    let insert = '';
    for (const edit of edits) {
        if (!/^[A-Za-z_][\w:.-]*$/.test(edit.name) || seen.has(edit.name))
            throw new Error('Invalid or duplicate attribute edit');
        seen.add(edit.name);
        if (edit.value !== null) {
            const tokens = [...tokenize({ path: source.path, text: `<x ${edit.name}=${edit.value}/>` })];
            const token = tokens[0];
            if (
                tokens.length !== 1 ||
                token.kind !== 'open' ||
                token.name !== 'x' ||
                token.attributes.length !== 1 ||
                !token.selfClosing
            )
                throw new Error('Enter one quoted literal or brace expression');
            const value = token.attributes[0].value;
            if (value.kind === 'expression') compileExpression(value.text);
            if (value.kind === 'interpolation')
                value.parts.forEach(part => part.kind === 'expression' && compileExpression(part.text));
        }
        const attribute = node.attributes.find(a => a.name === edit.name);
        if (attribute)
            changes.push(
                edit.value === null
                    ? {
                          start: source.text.slice(0, attribute.span.start).trimEnd().length,
                          end: attribute.span.end,
                          value: '',
                      }
                    : { ...attribute.value.span, value: edit.value },
            );
        else if (edit.value !== null) insert += ` ${edit.name}=${edit.value}`;
    }
    if (insert)
        changes.push({
            start: node.openEnd - (node.selfClosing ? 2 : 1),
            end: node.openEnd - (node.selfClosing ? 2 : 1),
            value: insert,
        });
    let text = source.text;
    for (const change of changes.sort((a, b) => b.start - a.start))
        text = text.slice(0, change.start) + change.value + text.slice(change.end);
    return text;
}

/** A value as the text of an attribute: text quoted, its braces escaped so it holds no expression; anything else as an expression. */
export const attributeValue = (value: unknown) =>
    typeof value === 'string'
        ? `"${value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;')}"`
        : `{${String(value)}}`;

/** A call of a definition by the name a note reaches it by, its arguments written as attributes. */
export const callSource = (name: string, values: Record<string, unknown>) =>
    `<${name}${Object.entries(values)
        .map(([key, value]) => ` ${key}=${attributeValue(value)}`)
        .join('')}/>`;
