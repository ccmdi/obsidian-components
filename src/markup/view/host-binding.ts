/** The parts of an element a Host declaration writes to. */
export interface HostElement {
    classList: { contains(token: string): boolean; add(token: string): void; remove(token: string): void };
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    style: {
        getPropertyValue(name: string): string;
        getPropertyPriority(name: string): string;
        setProperty(name: string, value: string, priority?: string): void;
        removeProperty(name: string): void;
    };
}
const claims = new WeakMap<HostElement, Map<string, HostBinding>>();

/** One Host declaration's class tokens, attributes and CSS properties on its element; each is claimed by one declaration and restored when released. */
export class HostBinding {
    private element?: HostElement;
    private restores = new Map<string, () => void>();
    apply(element: HostElement, props: Record<string, unknown>, styles: Record<string, unknown>): void {
        if (this.element !== element) {
            this.release();
            this.element = element;
        }
        const wanted = new Map<string, string>();
        for (const token of typeof props.class === 'string' ? props.class.split(/\s+/).filter(Boolean) : [])
            wanted.set(`class ${token}`, token);
        for (const [name, value] of Object.entries(props))
            if (name !== 'class' && value != null && value !== false)
                wanted.set(`attribute ${name}`, value === true ? '' : String(value));
        for (const [name, value] of Object.entries(styles)) if (value != null) wanted.set(`css ${name}`, String(value));
        for (const [key, restore] of [...this.restores])
            if (!wanted.has(key)) {
                restore();
                this.restores.delete(key);
            }
        let owners = claims.get(element);
        if (!owners) claims.set(element, (owners = new Map()));
        for (const [key, value] of wanted) {
            const owner = owners.get(key);
            if (owner && owner !== this) throw new Error(`Two Host declarations set the ${key} of one element`);
            if (!owner) {
                owners.set(key, this);
                this.restores.set(key, restorer(element, key, owners));
            }
            write(element, key, value);
        }
    }
    release(): void {
        for (const restore of this.restores.values()) restore();
        this.restores.clear();
        this.element = undefined;
    }
}
function write(element: HostElement, key: string, value: string): void {
    const [kind, name] = key.split(' ');
    if (kind === 'class') element.classList.add(name);
    else if (kind === 'attribute') element.setAttribute(name, value);
    else element.style.setProperty(name, value);
}
function restorer(element: HostElement, key: string, owners: Map<string, HostBinding>): () => void {
    const [kind, name] = key.split(' ');
    const release = () => owners.delete(key);
    if (kind === 'class') {
        const had = element.classList.contains(name);
        return () => {
            release();
            if (!had) element.classList.remove(name);
        };
    }
    if (kind === 'attribute') {
        const before = element.getAttribute(name);
        return () => {
            release();
            if (before === null) element.removeAttribute(name);
            else element.setAttribute(name, before);
        };
    }
    const before = element.style.getPropertyValue(name),
        priority = element.style.getPropertyPriority(name);
    return () => {
        release();
        if (before) element.style.setProperty(name, before, priority);
        else element.style.removeProperty(name);
    };
}
