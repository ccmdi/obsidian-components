import { Lifetime } from './lifetime';

export type Snapshot<T> =
    | { status: 'pending'; revision: number; previous?: T }
    | { status: 'ready'; revision: number; value: T }
    | { status: 'failed'; revision: number; error: unknown; previous?: T };

export interface Sink<T> {
    ready(value: T): void;
    pending(): void;
    fail(error: unknown): void;
}

export const Sink = {
    contramap<A, B>(sink: Sink<B>, project: (value: A) => B): Sink<A> {
        return {
            ready: value => sink.ready(project(value)),
            pending: () => sink.pending(),
            fail: error => sink.fail(error),
        };
    },
};

export class Publication<T> {
    private revision = 0;
    constructor(
        private lifetime: Lifetime,
        private sink: Sink<T>,
    ) {}
    read(work: () => Promise<T>): void;
    read<U>(work: () => Promise<U>, project: (value: U) => T): void;
    read<U>(work: () => Promise<U>, project?: (value: U) => T): void {
        const revision = ++this.revision;
        work().then(
            value => {
                if (revision === this.revision && !this.lifetime.disposed)
                    this.sink.ready(project ? project(value) : (value as unknown as T));
            },
            error => {
                if (revision === this.revision && !this.lifetime.disposed) this.sink.fail(error);
            },
        );
    }
}

/** An answer as plain data and back, for a resource whose answers are not plain data. */
export interface Plain<T> {
    plain(value: T): unknown;
    revive(plain: unknown): T;
}

/** Each resource object is a capability namespace; keys never cross objects. */
export interface Resource<I, T> {
    key(input: I): string;
    equal?(left: T, right: T): boolean;
    open(input: I, sink: Sink<T>, lifetime: Lifetime): void;
    /** Its last answer for each input is kept across sessions and answers a new read at once, until it answers again. */
    kept?: true | Plain<T>;
    /** For a kept resource: names, through `want`, the inputs whose answers are worth keeping before anything reads them, for as long as `lifetime` lives. */
    ahead?(want: (input: I) => void, lifetime: Lifetime): void;
}

export interface Lease<T> {
    readonly snapshot: Snapshot<T>;
    subscribe(notify: () => void): () => void;
    /** The answer held now was shown: keep it for the next read of this input. */
    keep(): void;
    release(): void;
}

/** Where kept answers live between sessions: one text per key, read and written synchronously. */
export interface Memory {
    has(key: string): boolean;
    get(key: string): string | undefined;
    set(key: string, text: string): void;
}

/** A memory, and the one name under which each kept resource's answers are filed. */
export interface Keeping {
    memory: Memory;
    name(resource: Resource<any, any>): string;
}

const KEEP_AFTER_MS = 500;

interface Entry<T> {
    snapshot: Snapshot<T>;
    lifetime: Lifetime;
    refs: number;
    listeners: Set<() => void>;
    /** Where its answer is kept, for a kept resource in a store that keeps. */
    memoryKey?: string;
    /** The snapshot is the kept answer and the resource has not answered yet. */
    recalled: boolean;
}

/** Sharing, publication equality, revisioning, cancellation and kept answers have one owner. */
export class ResourceStore {
    private resources = new Map<Resource<any, any>, Map<string, Entry<any>>>();
    private lifetime = new Lifetime();
    private written = new Map<string, string>();
    private due = new Map<string, () => string>();
    private flushing: ReturnType<typeof setTimeout> | undefined;

    constructor(private keeping?: Keeping) {}

    acquire<I, T>(resource: Resource<I, T>, input: I): Lease<T> {
        if (this.lifetime.disposed) throw new Error('Resource store is disposed');
        let entries = this.resources.get(resource);
        if (!entries) this.resources.set(resource, (entries = new Map()));
        const key = resource.key(input);
        let entry = entries.get(key) as Entry<T> | undefined;
        if (!entry) {
            const memoryKey = this.keeping && resource.kept ? this.memoryKey(resource, key) : undefined;
            const kept = memoryKey === undefined ? undefined : this.recall(resource, memoryKey);
            entry = {
                snapshot: kept ?? { status: 'pending', revision: 0 },
                lifetime: this.lifetime.child(),
                refs: 0,
                listeners: new Set(),
                memoryKey,
                recalled: kept !== undefined,
            };
            entries.set(key, entry);
            const current = entry;
            const publish = (next: Snapshot<T>) => {
                if (current.lifetime.disposed) return;
                const before = current.snapshot,
                    recalled = current.recalled;
                if (next.status === 'pending' && (before.status === 'pending' || recalled)) return;
                current.recalled = false;
                if (
                    !recalled &&
                    next.status === 'ready' &&
                    before.status === 'ready' &&
                    (resource.equal ?? Object.is)(next.value, before.value)
                )
                    return;
                current.snapshot = { ...next, revision: before.revision + 1 };
                for (const notify of [...current.listeners]) notify();
            };
            const retained = (): { previous?: T } =>
                current.snapshot.status === 'ready'
                    ? { previous: current.snapshot.value }
                    : 'previous' in current.snapshot
                      ? { previous: current.snapshot.previous }
                      : {};
            try {
                resource.open(
                    input,
                    {
                        ready: value => publish({ status: 'ready', revision: 0, value }),
                        pending: () => publish({ status: 'pending', revision: 0, ...retained() }),
                        fail: error => publish({ status: 'failed', revision: 0, error, ...retained() }),
                    },
                    current.lifetime,
                );
            } catch (error) {
                publish({ status: 'failed', revision: 0, error, ...retained() });
            }
        }
        const held = entry;
        held.refs++;
        let released = false;
        const subscriptions = new Set<() => void>();
        return {
            get snapshot() {
                return held.snapshot;
            },
            subscribe: notify => {
                if (released) throw new Error('Lease is released');
                const listener = () => notify();
                held.listeners.add(listener);
                const off = () => {
                    held.listeners.delete(listener);
                    subscriptions.delete(off);
                };
                subscriptions.add(off);
                return off;
            },
            keep: () => {
                const { snapshot, memoryKey } = held;
                if (released || memoryKey === undefined || held.recalled || snapshot.status !== 'ready') return;
                const kept = resource.kept!;
                this.due.set(memoryKey, () =>
                    JSON.stringify(kept === true ? snapshot.value : kept.plain(snapshot.value)),
                );
                this.flushing ??= setTimeout(() => this.flush(), KEEP_AFTER_MS);
            },
            release: () => {
                if (released) return;
                released = true;
                subscriptions.forEach(off => off());
                if (--held.refs === 0) {
                    entries!.delete(key);
                    held.lifetime.dispose();
                    if (!entries!.size) this.resources.delete(resource);
                }
            },
        };
    }

    /** Keeps an answer for each input the resource wants ahead of any read that has none kept, one input at a time with a yield between, until stopped. */
    fill<I, T>(resource: Resource<I, T>): () => void {
        const keeping = this.keeping,
            ahead = resource.ahead;
        if (!keeping || !resource.kept || !ahead)
            throw new Error('Only a store that keeps fills, and only a kept resource that names inputs ahead');
        const lifetime = this.lifetime.child(),
            wanted = new Map<string, I>();
        let filling = false;
        const fill = async () => {
            filling = true;
            for (const [key, input] of wanted) {
                if (lifetime.disposed) break;
                wanted.delete(key);
                if (!keeping.memory.has(this.memoryKey(resource, key))) await this.answer(resource, input, lifetime);
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            filling = false;
        };
        ahead.call(
            resource,
            input => {
                if (lifetime.disposed) return;
                wanted.set(resource.key(input), input);
                if (!filling) void fill();
            },
            lifetime,
        );
        return () => lifetime.dispose();
    }

    dispose(): void {
        this.flush();
        this.lifetime.dispose();
        this.resources.clear();
    }

    /** Opens the resource for one input with no reader, waits for its answer, keeps it and lets go. */
    private async answer<I, T>(resource: Resource<I, T>, input: I, lifetime: Lifetime): Promise<void> {
        const lease = this.acquire(resource, input);
        await new Promise<void>(settle => {
            const stop = lifetime.own(settle);
            const check = () => {
                if (lease.snapshot.status !== 'pending') stop();
            };
            lease.subscribe(check);
            check();
        });
        if (!lifetime.disposed) lease.keep();
        lease.release();
    }

    private memoryKey(resource: Resource<any, any>, key: string): string {
        return JSON.stringify([this.keeping!.name(resource), key]);
    }

    private recall<T>(resource: Resource<any, T>, memoryKey: string): Snapshot<T> | undefined {
        const text = this.keeping!.memory.get(memoryKey);
        if (text === undefined) return undefined;
        this.written.set(memoryKey, text);
        const kept = resource.kept!,
            plain = JSON.parse(text);
        return { status: 'ready', revision: 0, value: kept === true ? plain : kept.revive(plain) };
    }

    private flush(): void {
        clearTimeout(this.flushing);
        this.flushing = undefined;
        for (const [memoryKey, text] of this.due) {
            const next = text();
            if (this.written.get(memoryKey) === next) continue;
            this.written.set(memoryKey, next);
            this.keeping!.memory.set(memoryKey, next);
        }
        this.due.clear();
    }
}

/** Locations expose revision-checked persistence, not a source-string writer. */
export interface Location<T, P> {
    read: Resource<void, T>;
    commit(expectedRevision: number, patch: P): Promise<number>;
}
