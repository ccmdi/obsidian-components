/** A run of inline markdown that holds no other: plain text, a wikilink, a web link or code. */
export type InlineLeaf =
    | { kind: 'text'; text: string }
    | { kind: 'link'; target: string; label: string }
    | { kind: 'url'; href: string; label: string }
    | { kind: 'code'; text: string };
/** A run of single-line markdown: a leaf, or bold or italic text, which holds leaves only since its text has no asterisk. */
export type InlineToken = InlineLeaf | { kind: 'strong' | 'em'; children: InlineLeaf[] };

const INLINE =
    /(\[\[([^\]|]+)(?:\|([^\]]+))?\]\])|(\[([^\]]+)\]\(([^)]+)\))|(\*\*([^*]+)\*\*)|(\*([^*]+)\*)|(`([^`]+)`)/g;

/** Text as the runs of inline markdown it reads as, leftmost match first: a wikilink's target and label trimmed, an emphasis read again inside. */
export function inlineTokens(text: string): InlineToken[] {
    const tokens: InlineToken[] = [],
        pattern = new RegExp(INLINE.source, 'g');
    let at = 0;
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
        if (m.index > at) tokens.push({ kind: 'text', text: text.slice(at, m.index) });
        if (m[1]) tokens.push({ kind: 'link', target: m[2].trim(), label: (m[3] ?? m[2]).trim() });
        else if (m[4]) tokens.push({ kind: 'url', href: m[6], label: m[5] });
        else if (m[7]) tokens.push({ kind: 'strong', children: leaves(m[8]) });
        else if (m[9]) tokens.push({ kind: 'em', children: leaves(m[10]) });
        else tokens.push({ kind: 'code', text: m[12] });
        at = m.index + m[0].length;
    }
    if (at < text.length) tokens.push({ kind: 'text', text: text.slice(at) });
    return tokens;
}

function leaves(text: string): InlineLeaf[] {
    return inlineTokens(text).map(token => {
        if ('children' in token) throw new Error('Emphasis holds no emphasis');
        return token;
    });
}
