import type { App } from 'obsidian';
import type Muuri from 'muuri';
import { Closure, NodeDriver } from '../../view/model';
import { whenQuiet } from '../../view/quiet';

const MARGIN = 4;

/**
 * The widget space's grid: a scrolling container whose items, its call's content, Muuri lays out in columns of the given count and lets a person drag.
 * Each item is told by its position among the items: `add` on a double-click on the space around them, `remove` on a right-click and `edit` on a
 * middle-click on one, `reorder` once a drag has changed their order, with `order` the former position of each in its new place. An item can be
 * dragged only while the call has a `reorder` action, and a right- or middle-click is left to the page while the call has no action for it.
 */
export function widgetGrid(app: App, Grid: typeof Muuri): NodeDriver {
    return {
        args: {
            columns: { type: 'number', required: true, params: {} },
            content: { type: 'view', required: false, params: {} },
            add: { type: 'action', required: false, params: {} },
            edit: { type: 'action', required: false, params: {} },
            remove: { type: 'action', required: false, params: {} },
            reorder: { type: 'action', required: false, params: {} },
        },
        make(props, owner, doc, _anchor, act) {
            const win = doc.defaultView!;
            let latest = props,
                stage: 'placing' | 'drawing' | 'drawn' = 'placing',
                filled = false;
            const columns = () => Math.max(1, Math.floor(Number(latest.columns)));
            const bound = (name: string) => (latest[name] as Closure).body.length > 0;
            const container = doc.createElement('div'),
                grid = doc.createElement('div'),
                skeleton = doc.createElement('div');
            container.setAttribute('class', 'widget-space-container');
            grid.setAttribute('class', 'widget-space-grid');
            skeleton.setAttribute('class', 'widget-space-skeleton');
            skeleton.style.cssText = `
        position: absolute; top: 0; left: 0; right: 0; bottom: 0;
        background-color: var(--background-primary); z-index: 10;
        display: grid; grid-template-columns: repeat(${columns()}, 1fr); gap: 8px; padding: 12px;
        align-content: start;
    `;
            container.append(grid, skeleton);
            const items = () => Array.from(grid.childNodes).filter((node): node is HTMLElement => node.nodeType === 1);
            const contentOf = (item: HTMLElement) =>
                Array.from(item.childNodes).find((node): node is HTMLElement => node.nodeType === 1);
            const getWidgetWidth = () => Math.floor((grid.offsetWidth - columns() * MARGIN * 2) / columns());
            let muuri: Muuri | undefined;
            const prepared = new Map<HTMLElement, HTMLElement>();
            /** Muuri takes a grid only once it is in the document; it is made at the first layout that has a box to lay out in. */
            const made = () => {
                const grown = new Grid(grid, {
                    items: '.widget-item',
                    dragEnabled: true,
                    dragSortHeuristics: { sortInterval: 100, minDragDistance: 10, minBounceBackAngle: 1 },
                    layout: (_, layoutId, layoutItems, __, ___, callback) => {
                        const colWidth = getWidgetWidth() + MARGIN * 2;
                        const columnY = new Array(columns()).fill(0);
                        const slots: number[] = [];

                        layoutItems.forEach((item, i) => {
                            const col = i % columns();
                            const el = item.getElement();
                            const h = el ? el.offsetHeight + MARGIN * 2 : 100;
                            slots.push(col * colWidth, columnY[col]);
                            columnY[col] += h;
                        });

                        callback({
                            id: layoutId,
                            items: layoutItems,
                            slots,
                            styles: { height: `${Math.max(...columnY, 0)}px` },
                        });
                    },
                    layoutDuration: 0,
                    dragStartPredicate: (item, event) =>
                        bound('reorder')
                            ? Grid.ItemDrag.defaultStartPredicate(item, event, { distance: 10, delay: 0 })
                            : false,
                    dragSort: true,
                    dragSortPredicate: { threshold: 50, action: 'move' },
                    dragAutoScroll: {
                        targets: [{ element: container, priority: 0, axis: Grid.AutoScroller.AXIS_Y }],
                        threshold: 50,
                        speed: Grid.AutoScroller.smoothSpeed(500, 800, 1000),
                    },
                });
                grown.on('dragStart', item => {
                    const el = item.getElement();
                    if (el) {
                        el.style.zIndex = '1000';
                        el.style.boxShadow = '0 8px 24px rgba(0,0,0,0.2)';
                    }
                });
                grown.on('dragEnd', item => {
                    const el = item.getElement();
                    if (el) {
                        el.style.zIndex = '';
                        el.style.boxShadow = '';
                    }
                    const placed = items(),
                        order = grown.getItems().map(held => placed.indexOf(held.getElement()!));
                    if (order.some((at, index) => at !== index)) act('reorder', { order });
                    const suppressClick = (e: Event) => {
                        e.stopPropagation();
                        e.preventDefault();
                    };
                    container.addEventListener('click', suppressClick, { capture: true, once: true });
                    win.setTimeout(() => {
                        container.removeEventListener('click', suppressClick, { capture: true });
                    }, 50);
                });
                return grown;
            };
            const updateWidgetWidths = () => {
                const width = getWidgetWidth();
                items().forEach(w => (w.style.width = `${width}px`));
                muuri?.refreshItems();
                muuri?.layout(false);
            };
            const gridResizeObserver = new win.ResizeObserver(updateWidgetWidths);
            gridResizeObserver.observe(grid);
            const contentResizeObserver = new win.ResizeObserver(() => {
                muuri?.refreshItems();
                muuri?.layout(false);
            });
            /** The skeleton lifts two frames after a layout of the items at their drawn sizes, unless the grid has been hidden since. */
            const uncover = () => {
                grid.classList.remove('transitions-enabled');
                muuri!.refreshItems();
                muuri!.layout(false);
                win.requestAnimationFrame(() =>
                    win.requestAnimationFrame(() => {
                        if (!container.getClientRects().length) return;
                        grid.classList.add('initial-load-done', 'transitions-enabled');
                        skeleton.style.display = 'none';
                    }),
                );
            };
            const drawn = () => {
                stage = 'drawn';
                uncover();
            };
            /** Muuri holds the items in the order they are placed in, each sized to its column, and lays them out; the skeleton stays until the items first go quiet. */
            const sync = () => {
                if (!container.isConnected || !container.getClientRects().length) return;
                const placed = items(),
                    fresh = placed.filter(el => !prepared.has(el));
                for (const [el, content] of [...prepared])
                    if (!placed.includes(el)) {
                        prepared.delete(el);
                        contentResizeObserver.unobserve(content);
                    }
                if (fresh.length) {
                    grid.classList.remove('transitions-enabled');
                    const width = getWidgetWidth();
                    for (const el of fresh) {
                        const content = contentOf(el)!;
                        el.style.width = `${width}px`;
                        prepared.set(el, content);
                        contentResizeObserver.observe(content);
                    }
                    win.requestAnimationFrame(() => grid.classList.add('transitions-enabled'));
                }
                const grown = (muuri ??= made());
                const gone = grown.getItems().filter(item => !placed.includes(item.getElement()!));
                if (gone.length) grown.remove(gone, { layout: false });
                const held = grown.getItems().map(item => item.getElement());
                const unheld = placed.filter(el => !held.includes(el));
                if (unheld.length) grown.add(unheld, { layout: false });
                if (grown.getItems().some((item, at) => item.getElement() !== placed[at]))
                    grown.sort(
                        placed.map(el => grown.getItem(el)!),
                        { layout: false },
                    );
                grown.refreshItems();
                grown.layout(true);
                if (stage !== 'placing') return;
                stage = 'drawing';
                if (placed.length) whenQuiet(grid, owner, drawn);
                else drawn();
            };
            const visibilityObserver = new win.IntersectionObserver(
                entries =>
                    entries.forEach(entry => {
                        if (!entry.isIntersecting) skeleton.style.display = 'grid';
                        else if (stage === 'placing') sync();
                        else if (stage === 'drawn') uncover();
                    }),
                { threshold: 0.01 },
            );
            visibilityObserver.observe(container);

            const itemOf = (target: EventTarget | null): HTMLElement | null => {
                for (let at = target as Node | null; at && at !== grid; at = at.parentNode)
                    if (at.parentNode === grid) return at as HTMLElement;
                return null;
            };
            const gesture = (name: string, e: MouseEvent) => {
                const item = itemOf(e.target);
                if (!item || e.defaultPrevented || !bound(name)) return;
                e.preventDefault();
                act(name, { index: items().indexOf(item) });
            };
            grid.addEventListener('contextmenu', e => gesture('remove', e));
            grid.addEventListener('mousedown', e => {
                if (e.button === 1) gesture('edit', e);
            });
            container.addEventListener('dblclick', e => {
                if (e.target === container || e.target === grid) act('add', {});
            });
            const handleLink = async (e: MouseEvent) => {
                const target = e.target as HTMLElement;
                if (!target.classList.contains('internal-link')) return;
                if (e.type === 'click' && e.button !== 0) return;
                if (e.type === 'auxclick' && e.button !== 1) return;
                e.preventDefault();
                e.stopPropagation();
                const href = target.getAttribute('data-href');
                if (href) {
                    await app.workspace.openLinkText(
                        href,
                        '',
                        e.button === 1 || e.ctrlKey || e.metaKey ? 'tab' : false,
                    );
                }
            };
            container.addEventListener('click', handleLink);
            container.addEventListener('auxclick', handleLink);

            owner.own(() => {
                visibilityObserver.disconnect();
                gridResizeObserver.disconnect();
                contentResizeObserver.disconnect();
                muuri?.destroy();
            });
            return {
                node: container,
                update(next) {
                    const before = columns();
                    latest = next;
                    if (columns() !== before) updateWidgetWidths();
                },
                content: {
                    parent: grid,
                    place() {
                        if (!filled) {
                            filled = true;
                            for (let i = 0; i < Math.max(3, items().length); i++) {
                                const cell = doc.createElement('div');
                                cell.setAttribute('class', 'widget-skeleton');
                                skeleton.append(cell);
                            }
                            grid.setAttribute('data-initial-load-complete', 'true');
                        }
                        sync();
                    },
                },
            };
        },
    };
}
