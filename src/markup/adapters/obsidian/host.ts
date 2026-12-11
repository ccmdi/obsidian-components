import { Lifetime } from '../../kernel/lifetime';
import { Mount, MountOptions, Scheduler } from '../../kernel/mount';
import { ResourceStore } from '../../kernel/resources';

/** The only layout interpretation; scrolling offscreen is not hiding, and content that renders no element is never hidden. */
export function mountAt<T>(
    store: ResourceStore,
    scheduler: Scheduler,
    el: HTMLElement,
    options: Omit<MountOptions<T>, 'hidden'>,
    laidOut: () => Element | null = () => el,
): Mount<T> {
    const mount = new Mount(store, scheduler, {
        ...options,
        hidden: painted => (el.isConnected ? laidOut()?.getClientRects().length === 0 : painted),
    });
    const win = el.ownerDocument.defaultView ?? window;
    const observer = new win.IntersectionObserver(() => mount.reveal());
    observer.observe(el);
    mount.lifetime.own(() => observer.disconnect());
    mount.lifetime.own(el.onNodeInserted(() => mount.reveal()));
    return mount;
}

/** Attach a kernel lifetime to an Obsidian owner without leaking global state. */
export function ownedBy(owner: { register(dispose: () => void): unknown }): Lifetime {
    const lifetime = new Lifetime();
    owner.register(() => lifetime.dispose());
    return lifetime;
}
