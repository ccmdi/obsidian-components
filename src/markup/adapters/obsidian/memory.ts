import { App } from 'obsidian';
import { Memory } from '../../kernel/resources';

const PREFIX = 'components-kept-1:';
const INDEX = `${PREFIX}index`;
/** Characters all kept answers may take together; an answer longer than this is not kept. */
export const BUDGET = 1_000_000;

/**
 * Kept answers in the vault's local storage, one entry each, beside an index of their sizes from least to most recently used.
 * Only the index is read up front; a lookup reads its own entry. Past the budget, the least recently used entries go.
 */
export function localMemory(app: App): Memory {
    const sizes = new Map<string, number>((app.loadLocalStorage(INDEX) as [string, number][] | null) ?? []);
    const forget = (key: string) => {
        sizes.delete(key);
        app.saveLocalStorage(PREFIX + key, null);
    };
    return {
        has: key => sizes.has(key),
        get(key) {
            const size = sizes.get(key);
            if (size === undefined) return undefined;
            const text = app.loadLocalStorage(PREFIX + key);
            // The index and its entries are written apart, so an entry can be gone while the index still lists it.
            if (typeof text !== 'string') {
                forget(key);
                return undefined;
            }
            sizes.delete(key);
            sizes.set(key, size);
            return text;
        },
        set(key, text) {
            sizes.delete(key);
            if (text.length > BUDGET) forget(key);
            else {
                let total = [...sizes.values()].reduce((sum, size) => sum + size, text.length);
                for (const [old, size] of sizes) {
                    if (total <= BUDGET) break;
                    forget(old);
                    total -= size;
                }
                sizes.set(key, text.length);
                app.saveLocalStorage(PREFIX + key, text);
            }
            app.saveLocalStorage(INDEX, [...sizes]);
        },
    };
}
