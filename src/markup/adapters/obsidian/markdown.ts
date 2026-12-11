import { App, Component, MarkdownRenderer } from 'obsidian';
import { Lifetime } from '../../kernel/lifetime';
import { drawing } from '../../view/drawing';
import { NodeDriver } from '../../view/model';

const QUIET_MS = 50;

/** Gives an element a class once nothing in it has changed for a while. */
function settle(element: HTMLElement, settled: string, lifetime: Lifetime): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => quiet());
    const quiet = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            observer.disconnect();
            element.classList.add(settled);
        }, QUIET_MS);
    };
    observer.observe(element, { childList: true, subtree: true, attributes: true });
    quiet();
    lifetime.own(() => {
        clearTimeout(timer);
        observer.disconnect();
    });
}

/** The forms of the markdown element, its `markdownForm` Arg type. */
export const markdownForm = (value: unknown): boolean => value === 'inline' || value === 'block';

/**
 * Markdown as Obsidian renders it, synchronously for text, its links resolved from the note at `source`. The `inline` form flows it in a span shown
 * inline, each paragraph shown inline too; the `block` form draws it into the element its call renders in, laid out as Obsidian lays it out.
 * With `settled`, the span or that element takes the class once a render has gone quiet, and keeps it while the markdown lives.
 */
export function markdownElement(app: App): NodeDriver {
    return {
        args: {
            text: { type: 'string', required: true, params: {} },
            source: { type: 'string', required: false, params: {} },
            form: {
                type: 'markdownForm',
                required: false,
                params: {},
                default: { kind: 'value', value: { kind: 'literal', value: 'inline', span: { start: 0, end: 0 } } },
            },
            settled: { type: 'string', required: false, params: {} },
        },
        make(props, owner, doc, anchor) {
            const { form, settled } = props;
            const span = form === 'inline' ? doc.createElement('span') : null;
            span?.setAttribute('style', 'display: inline');
            const into = span ?? anchor;
            if (typeof settled === 'string') owner.own(() => into.classList.remove(settled));
            let rendering = owner.child();
            const render = (next: Record<string, unknown>) => {
                if (next.form !== form || next.settled !== settled)
                    throw new Error('A markdown element keeps the form and settled class it was made with');
                rendering.dispose();
                const current = (rendering = owner.child()),
                    drawn = drawing(into),
                    component = new Component();
                component.load();
                current.own(() => {
                    component.unload();
                    drawn.clear();
                });
                const rendered = MarkdownRenderer.render(
                    app,
                    String(next.text),
                    into,
                    String(next.source ?? ''),
                    component,
                );
                span?.querySelectorAll('p').forEach(paragraph => {
                    paragraph.style.display = 'inline';
                });
                if (typeof settled === 'string' && !into.classList.contains(settled))
                    void rendered.then(() => {
                        if (!current.disposed) settle(into, settled, current);
                    });
            };
            render(props);
            return { node: span, update: render };
        },
    };
}
