import { Lifetime } from './lifetime';
import { Lease, Resource, ResourceStore, Snapshot } from './resources';

interface Dependency {
    lease: Lease<any>;
    revision: number;
    observed?: Snapshot<any>;
}

export interface PassContext {
    readonly lifetime: Lifetime;
    read<I, T>(resource: Resource<I, T>, input: I): Snapshot<T>;
    ready<I, T>(resource: Resource<I, T>, input: I): Promise<T>;
}

export interface MountOptions<T> {
    owner: Lifetime;
    parent?: Mount<any>;
    /** False for an initially detached note under construction, true for a hidden host. */
    hidden?: (painted: boolean) => boolean;
    prepare(pass: PassContext): T | Promise<T>;
    commit(value: T, scope: Lifetime): void;
    error?: (error: unknown) => void;
}

type Paint<T> = { type: 'empty' } | { type: 'painted'; value: T; scope: Lifetime };
type Pass<T> =
    | { type: 'idle' | 'queued' | 'hidden'; paint: Paint<T> }
    | { type: 'rendering' | 'stale'; paint: Paint<T>; candidate: Lifetime }
    | { type: 'unloaded' };

/** One queue per runtime. Siblings can prepare concurrently; never await the queue. */
export class Scheduler {
    private queue = new Set<Mount<any>>();
    private scheduled = false;

    enqueue(mount: Mount<any>): void {
        this.queue.add(mount);
        if (this.scheduled) return;
        this.scheduled = true;
        queueMicrotask(() => {
            this.scheduled = false;
            const batch = [...this.queue];
            this.queue.clear();
            for (const next of batch.sort((a, b) => a.depth - b.depth)) void next.run();
        });
    }
}

/** Runtime mount: per-pass dependencies and candidate ownership, no DOM assumptions. */
export class Mount<T> {
    readonly lifetime: Lifetime;
    readonly stats = { passes: 0, commits: 0, failures: 0 };
    private dependencies: Dependency[] = [];
    private dependencyOwner: Lifetime | null = null;
    private pass: Pass<T> = { type: 'idle', paint: { type: 'empty' } };
    private children = new Set<Mount<any>>();
    readonly depth: number;

    constructor(
        private store: ResourceStore,
        private scheduler: Scheduler,
        private options: MountOptions<T>,
    ) {
        this.lifetime = options.owner.child();
        this.depth = (options.parent?.depth ?? -1) + 1;
        options.parent?.children.add(this);
        this.lifetime.own(() => {
            const pass = this.pass;
            this.pass = { type: 'unloaded' };
            if (pass.type === 'rendering' || pass.type === 'stale') pass.candidate.dispose();
            if (pass.type !== 'unloaded' && pass.paint.type === 'painted') pass.paint.scope.dispose();
            this.dependencies.forEach(dep => dep.lease.release());
            this.dependencies = [];
            options.parent?.children.delete(this);
        });
        this.invalidate();
    }

    invalidate(): void {
        if (this.lifetime.disposed) return;
        const pass = this.pass;
        switch (pass.type) {
            case 'unloaded':
            case 'stale':
            case 'queued':
                return;
            case 'rendering':
                this.pass = { ...pass, type: 'stale' };
                return;
            case 'idle':
            case 'hidden':
                this.pass = { type: this.hidden ? 'hidden' : 'queued', paint: pass.paint };
                if (this.pass.type === 'queued') this.scheduler.enqueue(this);
        }
    }

    reveal(): void {
        if (this.pass.type === 'hidden') this.invalidate();
    }

    dispose(): void {
        this.lifetime.dispose();
    }

    private get hidden(): boolean {
        return this.options.hidden?.(this.pass.type !== 'unloaded' && this.pass.paint.type === 'painted') ?? false;
    }
    private get preparing(): boolean {
        return ['queued', 'rendering', 'stale'].includes(this.pass.type);
    }

    private changed(): void {
        // During preparation, revisions are checked against the actual final reads.
        if (this.pass.type !== 'rendering' && this.pass.type !== 'stale') this.invalidate();
    }

    async run(): Promise<void> {
        if (this.lifetime.disposed || this.pass.type !== 'queued') return;
        if (this.options.parent?.preparing) return;
        if (this.hidden) {
            this.pass = { type: 'hidden', paint: this.pass.paint };
            return;
        }
        this.stats.passes++;
        const scope = this.lifetime.child();
        this.pass = { type: 'rendering', paint: this.pass.paint, candidate: scope };
        const dependencyOwner = this.lifetime.child();
        const deps: Dependency[] = [];
        const lookup = new Map<Resource<any, any>, Map<string, Dependency>>();
        let reading = true;
        const dependency = <I, V>(resource: Resource<I, V>, input: I): Dependency => {
            if (!reading) throw new Error('Resource read outside an active pass');
            if (scope.disposed) throw new Error('Render pass is disposed');
            let keys = lookup.get(resource);
            if (!keys) lookup.set(resource, (keys = new Map()));
            const key = resource.key(input);
            let dep = keys.get(key);
            if (!dep) {
                const lease = this.store.acquire(resource, input);
                dependencyOwner.own(() => lease.release());
                dep = { lease, revision: lease.snapshot.revision };
                deps.push(dep);
                keys.set(key, dep);
                // Read after subscribing: a synchronous update cannot slip through.
                lease.subscribe(() => this.changed());
            }
            return dep;
        };
        const context: PassContext = {
            lifetime: scope,
            read: (resource, input) => {
                const dep = dependency(resource, input);
                const state = dep.observed ?? dep.lease.snapshot;
                dep.observed = state;
                dep.revision = state.revision;
                return state;
            },
            ready: (resource, input) => {
                const dep = dependency(resource, input);
                return new Promise((resolve, reject) => {
                    let off = () => {};
                    const check = () => {
                        const state =
                            dep.observed && dep.observed.status !== 'pending' ? dep.observed : dep.lease.snapshot;
                        dep.revision = state.revision;
                        if (state.status === 'pending') return;
                        dep.observed = state;
                        off();
                        scope.signal.removeEventListener('abort', aborted);
                        if (state.status === 'ready') resolve(state.value);
                        else reject(state.error);
                    };
                    const aborted = () => {
                        off();
                        reject(new Error('Render pass is disposed'));
                    };
                    off = dep.lease.subscribe(check);
                    scope.signal.addEventListener('abort', aborted, { once: true });
                    check();
                });
            },
        };
        try {
            const value = await this.options.prepare(context);
            reading = false;
            const pass = this.pass as Pass<T>;
            if (pass.type === 'rendering' || pass.type === 'stale') {
                const stale = deps.some(dep => dep.revision !== dep.lease.snapshot.revision);
                if (!stale && pass.type === 'rendering' && !this.hidden) {
                    this.options.commit(value, scope);
                    if (this.lifetime.disposed) return;
                    if (pass.paint.type === 'painted') pass.paint.scope.dispose();
                    // Preserve an invalidation triggered synchronously by commit.
                    const next = this.pass as Pass<T>;
                    if (next.type === 'rendering' || next.type === 'stale')
                        this.pass = { ...next, paint: { type: 'painted', value, scope } };
                    this.stats.commits++;
                    for (const dep of deps) dep.lease.keep();
                } else this.pass = { ...pass, type: 'stale' };
            }
        } catch (error) {
            if (!this.lifetime.disposed) {
                this.stats.failures++;
                this.options.error?.(error);
            }
        } finally {
            reading = false;
            const beforeCleanup = this.pass as Pass<T>;
            if (
                beforeCleanup.type === 'unloaded' ||
                beforeCleanup.paint.type === 'empty' ||
                beforeCleanup.paint.scope !== scope
            )
                scope.dispose();
            const settled = this.pass as Pass<T>;
            if (settled.type === 'unloaded') dependencyOwner.dispose();
            else {
                this.dependencyOwner?.dispose();
                const afterCleanup = this.pass as Pass<T>;
                if (afterCleanup.type === 'unloaded') {
                    dependencyOwner.dispose();
                    return;
                }
                const stale = deps.some(dep => dep.revision !== dep.lease.snapshot.revision);
                this.dependencyOwner = dependencyOwner;
                this.dependencies = deps;
                this.pass = { type: 'idle', paint: afterCleanup.paint };
                if (afterCleanup.type === 'stale' || stale) this.invalidate();
                for (const child of this.children) if (child.pass.type === 'queued') this.scheduler.enqueue(child);
            }
        }
    }
}
