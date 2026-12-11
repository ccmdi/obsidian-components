import { Lifetime } from '../../kernel/lifetime';

/** Owned package assets. */
export function installStyles(css: string, owner: Lifetime, doc: Document = document): void {
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.append(style);
    owner.own(() => style.remove());
}
