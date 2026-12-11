export interface Span {
    start: number;
    end: number;
}
export interface Source {
    path: string;
    text: string;
    lineOffset?: number;
}

/** Offsets are UTF-16, matching both JavaScript strings and CodeMirror. */
export class SourceError extends Error {
    readonly line: number;
    readonly column: number;
    constructor(
        readonly source: Source,
        readonly span: Span,
        message: string,
        readonly related: Span[] = [],
    ) {
        const before = source.text.slice(0, span.start);
        const line = before.split('\n').length + (source.lineOffset ?? 0);
        const column = span.start - before.lastIndexOf('\n');
        super(`${source.path}:${line}:${column}: ${message}`);
        this.name = 'SourceError';
        this.line = line;
        this.column = column;
    }
}

export function decodeEntities(source: Source, raw: string, start: number): string {
    return raw.replace(/&([^;\s]*);/g, (match, entity: string, offset: number) => {
        const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
        if (Object.prototype.hasOwnProperty.call(named, entity)) return named[entity];
        const numeric = /^#(x[\da-f]+|\d+)$/i.exec(entity);
        if (numeric) {
            const value = numeric[1][0].toLowerCase() === 'x' ? parseInt(numeric[1].slice(1), 16) : Number(numeric[1]);
            if (value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff))
                return String.fromCodePoint(value);
        }
        throw new SourceError(
            source,
            { start: start + offset, end: start + offset + match.length },
            `Unknown or invalid entity &${entity};`,
        );
    });
}
