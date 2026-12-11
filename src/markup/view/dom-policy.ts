/** The compiler and DOM preflight share one executable-content policy. */
export function nativeTag(name: string): [string, string] {
    const [namespace, tag, extra] = name.split(':');
    if (
        !['html', 'svg'].includes(namespace) ||
        extra ||
        !tag ||
        !/^[A-Za-z][\w-]*$/.test(tag) ||
        ['script', 'style', 'iframe', 'object', 'embed'].includes(tag.toLowerCase())
    )
        throw new Error(`Unsupported native element ${name}`);
    return [namespace, tag];
}
export function domProperty(name: string, value?: unknown): void {
    if (
        !/^[\w:-]+$/.test(name) ||
        /^on/i.test(name) ||
        ['innerhtml', 'outerhtml', 'srcdoc', '__proto__'].includes(name.toLowerCase())
    )
        throw new Error(`Unsafe DOM property ${name}; use On actions instead`);
    if (
        ['href', 'src', 'action', 'formaction'].includes(name.toLowerCase()) &&
        /^\s*(javascript|vbscript):/i.test(String(value))
    )
        throw new Error('Executable URL is not allowed');
}

/** CSS declarations are values, never executable DOM property names or selector variants. */
export function cssProperty(name: string, value?: unknown): void {
    if (!/^(--[A-Za-z_][\w-]*|-?[a-z][a-z0-9-]*)$/.test(name)) throw new Error(`Invalid CSS property ${name}`);
    if (value != null && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value)))
        throw new Error(`CSS ${name} requires text, a finite number or null`);
}
