import { App } from 'obsidian';
import { Cell, Handle, Patch, same } from '../../kernel/cell';
import { Resource, Sink } from '../../kernel/resources';

/** A value this device keeps in the vault's local storage under a key: written there with each change, null while nothing is kept. */
class DeviceValue extends Cell<unknown> {
    constructor(
        private app: App,
        private storageKey: string,
    ) {
        super(app.loadLocalStorage(storageKey) ?? null);
    }
    async commit(expected: number, patch: Patch): Promise<number> {
        const revision = await super.commit(expected, patch);
        this.app.saveLocalStorage(this.storageKey, this.value);
        return revision;
    }
}

/** State that belongs to this device rather than to a note or a session, such as what is expanded: a Location over the vault's local storage for a key, published as a Handle. */
export function deviceLocation(app: App): Resource<{ key: string }, Handle> {
    return {
        key: input => input.key,
        equal: same,
        open({ key }, sink, lifetime) {
            if (typeof key !== 'string' || !key) throw new Error('device requires a storage key');
            const location = new DeviceValue(app, key);
            location.read.open(
                undefined,
                Sink.contramap(sink, () => location.handle()),
                lifetime,
            );
        },
    };
}
