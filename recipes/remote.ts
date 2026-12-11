import type { RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { same } from '../src/markup/kernel/cell';
import type { Resource } from '../src/markup/kernel/resources';

/** How a recipe reaches the network: Obsidian's `requestUrl`, or a stand-in answering the same requests. */
export type Send = (request: RequestUrlParam) => Promise<RequestUrlResponse>;
/** What a remote read holds: the value its last good response read as, and the message of the latest attempt when that one failed. */
export type Remote<T> = { value: T; error?: undefined } | { value?: T; error: string };

/**
 * A remote read for each input: sent when it is first held, then again `every` ms after each answer for as long as it is held.
 * Every response reaches `read` whatever its status; a request or read that throws answers its message beside the value before it.
 */
export function remote<I, T>(
    send: Send,
    request: (input: I) => RequestUrlParam,
    read: (response: RequestUrlResponse) => T,
    every: number,
): Resource<I, Remote<T>> {
    return {
        key: input => JSON.stringify(input),
        equal: same,
        open(input, sink, lifetime) {
            let last: Remote<T> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
            const attempt = async () => {
                let next: Remote<T>;
                try {
                    next = { value: read(await send({ ...request(input), throw: false })) };
                } catch (error) {
                    next = { ...last, error: (error as Error).message };
                }
                if (lifetime.disposed) return;
                sink.ready((last = next));
                timer = setTimeout(attempt, every);
            };
            lifetime.own(() => clearTimeout(timer));
            void attempt();
        },
    };
}
