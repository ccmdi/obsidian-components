import { Lifetime } from '../kernel/lifetime';

const QUIET_MS = 50;
const LONGEST_WAIT_MS = 1000;

/** Runs `then` once nothing in an element has changed for a while, or once it has waited long enough, unless `lifetime` goes first. */
export function whenQuiet(element: Element, lifetime: Lifetime, then: () => void): void {
    const win = element.ownerDocument.defaultView!;
    let timer: number | undefined;
    const observer = new win.MutationObserver(() => quiet());
    const stop = () => {
        win.clearTimeout(timer);
        win.clearTimeout(limit);
        observer.disconnect();
    };
    const settle = () => {
        stop();
        then();
    };
    const quiet = () => {
        win.clearTimeout(timer);
        timer = win.setTimeout(settle, QUIET_MS);
    };
    const limit = win.setTimeout(settle, LONGEST_WAIT_MS);
    observer.observe(element, { childList: true, subtree: true, attributes: true });
    quiet();
    lifetime.own(stop);
}
