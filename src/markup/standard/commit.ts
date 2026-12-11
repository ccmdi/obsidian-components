import { Handle, Patch } from '../kernel/cell';
import { Location } from '../kernel/resources';
import { Command } from '../view/registry';

interface Waiting {
    timer: ReturnType<typeof setTimeout>;
    settle: { resolve(revision: number): void; reject(error: unknown): void }[];
}
const waiting = new WeakMap<Location<unknown, Patch>, Waiting>();

/** One write once `quiet` ms pass without another to the same Location: the last patch lands, and every write it replaced settles with it. */
function afterQuiet(location: Location<unknown, Patch>, quiet: number, write: () => Promise<number>): Promise<number> {
    const held = waiting.get(location),
        settle = held?.settle ?? [];
    if (held) clearTimeout(held.timer);
    return new Promise((resolve, reject) => {
        settle.push({ resolve, reject });
        waiting.set(location, {
            settle,
            timer: setTimeout(() => {
                waiting.delete(location);
                write().then(
                    revision => settle.forEach(s => s.resolve(revision)),
                    error => settle.forEach(s => s.reject(error)),
                );
            }, quiet),
        });
    });
}

/** The one write path: a patch applied to the Location a Handle names, or with `path` to the part of its value at that path, checked against the revision it was read at. */
export const commit: Command = ({ location, operation, value, step, path, quiet }) => {
    const handle = location as Handle | undefined;
    if (!handle?.location?.commit) throw new Error('std/commit requires a Location handle');
    if (step !== undefined && typeof step !== 'number') throw new Error('std/commit step requires a number');
    if (quiet !== undefined && !(typeof quiet === 'number' && quiet >= 0))
        throw new Error('std/commit quiet requires a duration in ms');
    if (path !== undefined && !Array.isArray(path))
        throw new Error('std/commit path requires a list of item positions and member names');
    const write = () => handle.location.commit(handle.revision, { op: operation as Patch['op'], value, step, path });
    return quiet === undefined ? write() : afterQuiet(handle.location, quiet, write);
};
