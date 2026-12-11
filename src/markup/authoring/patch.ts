import { findElement, parseMarkup } from './markup';
import { Source } from './source';
import { tokenize } from './tokenizer';
import { compileExpression } from '../expression';

export interface AttributeEdit {
    name: string;
    value: string | null;
}
/** Edits value spans only. A null edit deletes; a quoted empty string stays empty. */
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
                edit.value === null ? { ...attribute.span, value: '' } : { ...attribute.value.span, value: edit.value },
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
