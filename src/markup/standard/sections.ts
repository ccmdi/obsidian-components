/** A heading of a note as its metadata lists it: level, text and the line it starts on. */
export interface Heading {
    level: number;
    heading: string;
    line: number;
}

/**
 * The trimmed text under the heading `# text` names, at exactly its level, up to the next heading of that level or higher;
 * null when the heading is missing or nothing is under it.
 */
export function sectionText(text: string, headings: Heading[], heading: string): string | null {
    const named = heading.match(/^(#+)\s*(.+)$/);
    if (!named) return null;
    const level = named[1].length,
        title = named[2].trim();
    const start = headings.find(h => h.level === level && h.heading.trim() === title);
    if (!start) return null;
    const next = headings.find(h => h.line > start.line && h.level <= start.level),
        lines = text.split('\n');
    return (
        lines
            .slice(start.line + 1, next ? next.line : lines.length)
            .join('\n')
            .trim() || null
    );
}
