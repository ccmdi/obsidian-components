import { Lifetime } from '../kernel/lifetime';
import { HostBinding } from './host-binding';
import { LayerDriver } from './model';

const GAP = 6,
    MARGIN = 8;

/**
 * Content on the document's body, centred under its anchor, kept inside the window and flipped above the anchor when it would overflow below.
 * `leave` runs once the pointer has been off both the anchor and the content for `delay` ms; `outside` on a mousedown off the content and off `within`, the anchor by default.
 */
export const flyout: LayerDriver = {
    args: {
        content: { type: 'view', required: false, params: {} },
        delay: { type: 'number', required: false, params: {} },
        within: { type: 'any', required: false, params: {} },
        leave: { type: 'action', required: false, params: {} },
        outside: { type: 'action', required: false, params: {} },
    },
    open(anchor, owner, act) {
        const doc = anchor.ownerDocument,
            win = doc.defaultView!,
            position = new HostBinding();
        let content: HTMLElement | null = null,
            hovered = owner.child(),
            props: Record<string, unknown> = {},
            timer: number | undefined;
        const listen = (target: EventTarget, name: string, listener: (event: Event) => void, scope: Lifetime) => {
            target.addEventListener(name, listener);
            scope.own(() => target.removeEventListener(name, listener));
        };
        const stay = () => win.clearTimeout(timer);
        const go = () => {
            stay();
            timer = win.setTimeout(() => act('leave', {}), Number(props.delay ?? 0));
        };
        const off = (target: Node, element: Node | null) => !element?.contains(target);
        listen(anchor, 'mouseenter', stay, owner);
        listen(anchor, 'mouseleave', go, owner);
        listen(
            doc,
            'mousedown',
            event => {
                const target = event.target as Node;
                if (off(target, content) && off(target, (props.within as Node | undefined) ?? anchor))
                    act('outside', {});
            },
            owner,
        );
        owner.own(stay);
        owner.own(() => position.release());
        return {
            parent: doc.body,
            place(element, next) {
                props = next;
                if (element !== content) {
                    hovered.dispose();
                    hovered = owner.child();
                    content = element;
                    if (element) {
                        listen(element, 'mouseenter', stay, hovered);
                        listen(element, 'mouseleave', go, hovered);
                    }
                }
                if (!element) return;
                const rect = anchor.getBoundingClientRect(),
                    width = element.offsetWidth,
                    height = element.offsetHeight;
                const left = Math.max(
                    MARGIN,
                    Math.min(rect.left + rect.width / 2 - width / 2, win.innerWidth - width - MARGIN),
                );
                const below = rect.bottom + GAP,
                    top = below + height > win.innerHeight - MARGIN ? rect.top - height - GAP : below;
                position.apply(element, {}, { left: `${left}px`, top: `${top}px` });
            },
        };
    },
};
