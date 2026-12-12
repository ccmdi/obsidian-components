import { test } from 'node:test';
import { strict as assert } from 'assert';
import { notes, vaultStorage } from './fixtures';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Memory, Publication, Resource, ResourceStore, Sink } from '../src/markup/kernel/resources';
import { BUDGET, localMemory } from '../src/markup/adapters/obsidian/memory';
import { Mount, MountOptions, PassContext, Scheduler } from '../src/markup/kernel/mount';
import { noteContext } from '../src/markup/adapters/obsidian/local';
import { TFile } from './mocks/obsidian';
import { headerSize, mediaSize } from '../src/markup/adapters/obsidian/media';
import { Cell, Handle, same } from '../src/markup/kernel/cell';
import { noteProperty, propertyLocation } from '../src/markup/adapters/obsidian/properties';
import { noteRow } from '../src/markup/adapters/obsidian/rows';
import { compileExpression } from '../src/markup/expression';
import { Evaluator } from '../src/markup/view/evaluate';
import { Registry } from '../src/markup/view/registry';
import { noteSection, noteTasks } from '../src/markup/adapters/obsidian/notes';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => (resolve = done));
    return { promise, resolve };
};
function signal(initial = 0) {
    let sink: Sink<number>;
    let value = initial;
    let opens = 0,
        closes = 0;
    const resource: Resource<void, number> = {
        key: () => '',
        open(_input, next, lifetime) {
            opens++;
            sink = next;
            next.ready(value);
            lifetime.own(() => closes++);
        },
    };
    return {
        resource,
        emit(next: number) {
            value = next;
            sink!.ready(next);
        },
        get opens() {
            return opens;
        },
        get closes() {
            return closes;
        },
    };
}
/** A memory over a map, counting its writes. */
function memory(): Memory & { texts: Map<string, string>; writes: number } {
    const texts = new Map<string, string>();
    return {
        texts,
        writes: 0,
        has: key => texts.has(key),
        get: key => texts.get(key),
        set(key, text) {
            this.writes++;
            texts.set(key, text);
        },
    };
}
/** A kept resource that answers only when told to. */
function kept<T>(declared: Resource<string, T>['kept'] = true) {
    const sinks = new Map<string, Sink<T>>();
    let opens = 0;
    const resource: Resource<string, T> = {
        key: input => input,
        kept: declared,
        equal: same,
        open(input, sink) {
            opens++;
            sinks.set(input, sink);
        },
    };
    return {
        resource,
        sink: (input: string) => sinks.get(input)!,
        get opens() {
            return opens;
        },
    };
}
const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
};
const bytes = (...parts: (number[] | string)[]) =>
    new Uint8Array(parts.flatMap(part => (typeof part === 'string' ? [...part].map(c => c.charCodeAt(0)) : part)));
const be16 = (n: number) => [(n >> 8) & 255, n & 255],
    le16 = (n: number) => [n & 255, (n >> 8) & 255],
    be32 = (n: number) => [...be16(n >>> 16), ...be16(n & 65535)];
const pngOf = (width: number, height: number) =>
    bytes([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', be32(width), be32(height), [8, 6, 0, 0, 0]);
/** A JPEG: an EXIF segment with an orientation, `filler` bytes of other metadata in segments of at most 60000, then the frame header. */
function jpegOf(width: number, height: number, turned = 1, filler = 0): Uint8Array {
    const exif = bytes(
        'Exif\0\0',
        'MM',
        [0, 42],
        be32(8),
        be16(1),
        be16(0x0112),
        be16(3),
        be32(1),
        be16(turned),
        [0, 0],
        be32(0),
    );
    const segments: number[][] = [[0xff, 0xe1, ...be16(exif.length + 2), ...exif]];
    for (let left = filler; left > 0; left -= 60000)
        segments.push([0xff, 0xe2, ...be16(Math.min(left, 60000) + 2), ...new Array(Math.min(left, 60000)).fill(7)]);
    return bytes([0xff, 0xd8], ...segments, [0xff, 0xc0], be16(17), [8], be16(height), be16(width), [3], [0xff, 0xd9]);
}
/** Media files in a vault, as Obsidian announces their creation and change, read whole as a mobile adapter does. */
function mediaVault() {
    const files = new Map<string, TFile>(),
        contents = new Map<TFile, Uint8Array>(),
        listeners = new Set<{ event: string; notify: (file: TFile) => void }>();
    let reads = 0;
    const emit = (event: string, file: TFile) =>
        [...listeners].filter(l => l.event === event).forEach(l => l.notify(file));
    const write = (path: string, data: Uint8Array, mtime: number) => {
        const file =
            files.get(path) ??
            Object.assign(new TFile(), {
                path,
                basename: path.replace(/\.\w+$/, ''),
                extension: path.split('.').pop()!,
            });
        const created = !files.has(path);
        file.stat = { ctime: 0, mtime, size: data.length };
        files.set(path, file);
        contents.set(file, data);
        emit(created ? 'create' : 'modify', file);
    };
    const app: any = {
        vault: {
            adapter: {},
            getAbstractFileByPath: (path: string) => files.get(path) ?? null,
            getFiles: () => [...files.values()],
            getResourcePath: (file: TFile) => `app://${file.path}`,
            readBinary: async (file: TFile) => {
                reads++;
                return contents.get(file)!.slice().buffer;
            },
            on: (event: string, notify: (file: TFile) => void) => {
                const ref = { event, notify };
                listeners.add(ref);
                return ref;
            },
            offref: (ref: never) => listeners.delete(ref),
        },
        workspace: { onLayoutReady: (ready: () => void) => ready() },
    };
    return {
        app,
        write,
        listeners,
        get reads() {
            return reads;
        },
    };
}
function fixture() {
    const owner = new Lifetime();
    const store = new ResourceStore();
    const scheduler = new Scheduler();
    owner.own(() => store.dispose());
    return {
        owner,
        store,
        scheduler,
        mount<T>(options: Pick<MountOptions<T>, 'prepare'> & Partial<MountOptions<T>>) {
            return new Mount(store, scheduler, { owner, commit() {}, ...options });
        },
    };
}

async function main() {
    await test('publication accepts only the latest live answer and projects only accepted successes', async () => {
        const owner = new Lifetime(),
            ready: number[] = [],
            failed: unknown[] = [],
            projected: number[] = [];
        const pending: { resolve(value: number): void; reject(error: unknown): void }[] = [];
        const publication = new Publication<number>(owner, {
            ready: value => ready.push(value),
            fail: error => failed.push(error),
            pending() {},
        });
        const read = () =>
            publication.read(
                () => new Promise<number>((resolve, reject) => pending.push({ resolve, reject })),
                value => {
                    projected.push(value);
                    return value * 2;
                },
            );
        read();
        read();
        read();
        pending[1].reject('stale failure');
        pending[0].resolve(1);
        pending[2].resolve(3);
        await tick();
        read();
        pending[3].reject('current failure');
        await tick();
        read();
        owner.dispose();
        pending[4].resolve(5);
        await tick();
        assert.deepEqual([ready, failed, projected], [[6], ['current failure'], [3]]);
    });
    await test('owned lifetimes dispose in reverse order exactly once, including late ownership', () => {
        const order: number[] = [];
        const life = new Lifetime();
        life.own(() => order.push(1));
        const child = life.child();
        child.own(() => order.push(2));
        life.dispose();
        life.dispose();
        life.own(() => order.push(3));
        assert.deepEqual(order, [2, 1, 3]);
    });
    await test('resource keys share acquisition, equal publication is quiet, last release cancels', () => {
        const store = new ResourceStore();
        const source = signal();
        const a = store.acquire(source.resource, undefined),
            b = store.acquire(source.resource, undefined);
        let calls = 0;
        a.subscribe(() => calls++);
        source.emit(0);
        source.emit(1);
        assert.equal(calls, 1);
        assert.equal(source.opens, 1);
        a.release();
        a.release();
        assert.equal(source.closes, 0);
        b.release();
        assert.equal(source.closes, 1);
        source.emit(2);
        assert.equal(calls, 1);
        store.dispose();
    });
    await test('identical key strings on distinct capabilities do not collide', () => {
        const f = fixture(),
            a = signal(1),
            b = signal(2);
        assert.equal((f.store.acquire(a.resource, undefined).snapshot as any).value, 1);
        assert.equal((f.store.acquire(b.resource, undefined).snapshot as any).value, 2);
        f.owner.dispose();
        assert.equal(a.closes, 1);
        assert.equal(b.closes, 1);
    });
    await test('publication in the subscribe/read window cannot be lost', async () => {
        const source = signal();
        class RacingStore extends ResourceStore {
            acquire<I, T>(resource: Resource<I, T>, input: I) {
                const lease = super.acquire(resource, input);
                return {
                    ...lease,
                    get snapshot() {
                        return lease.snapshot;
                    },
                    subscribe(notify: () => void) {
                        source.emit(4); // Deliberately before the listener is installed.
                        return lease.subscribe(notify);
                    },
                };
            }
        }
        const owner = new Lifetime(),
            store = new RacingStore(),
            scheduler = new Scheduler();
        const values: number[] = [];
        const m = new Mount(store, scheduler, {
            owner,
            prepare: p => (p.read(source.resource, undefined) as any).value,
            commit: v => values.push(v),
        });
        await tick();
        assert.deepEqual(values, [4]);
        assert.equal(m.stats.passes, 1);
        owner.dispose();
        store.dispose();
    });
    await test('pending/failure retain last-good data and disposal rejects new acquisitions', () => {
        const store = new ResourceStore();
        let sink!: Sink<number>;
        const resource: Resource<void, number> = {
            key: () => '',
            open(_i, next) {
                sink = next;
                next.ready(3);
            },
        };
        const lease = store.acquire(resource, undefined);
        sink.pending();
        assert.deepEqual(lease.snapshot, { status: 'pending', revision: 2, previous: 3 });
        const error = new Error('offline');
        sink.fail(error);
        assert.deepEqual(lease.snapshot, { status: 'failed', revision: 3, previous: 3, error });
        store.dispose();
        sink.ready(10);
        assert.equal(lease.snapshot.status, 'failed');
        assert.throws(() => store.acquire(resource, undefined), /disposed/);
        lease.release();
    });
    await test('note context follows renames of its own note and releases its listener', () => {
        let renamed!: (file: TFile, old: string) => void,
            released = 0;
        const app: any = {
            vault: {
                on: (_event: string, fn: typeof renamed) => {
                    renamed = fn;
                    return {};
                },
                offref: () => released++,
            },
        };
        const store = new ResourceStore();
        const lease = store.acquire(noteContext(app), { path: 'Notes/Example.md' });
        const moved = new TFile();
        moved.path = 'Elsewhere/Other.md';
        renamed(moved, 'Notes/Unrelated.md');
        assert.deepEqual((lease.snapshot as any).value, { path: 'Notes/Example.md' });
        renamed(moved, 'Notes/Example.md');
        assert.deepEqual((lease.snapshot as any).value, { path: 'Elsewhere/Other.md' });
        lease.release();
        assert.equal(released, 1);
        store.dispose();
    });
    await test('one relevant change, one pass; unrelated/equal values stay quiet', async () => {
        const f = fixture(),
            source = signal();
        const values: number[] = [];
        const m = f.mount({
            prepare: p => (p.read(source.resource, undefined) as any).value,
            commit: value => values.push(value),
        });
        await tick();
        source.emit(1);
        source.emit(1);
        await tick();
        assert.deepEqual(values, [0, 1]);
        assert.equal(m.stats.passes, 2);
        f.owner.dispose();
        assert.equal(source.closes, 1);
    });
    await test('conditional dependencies are replaced on every pass', async () => {
        const f = fixture(),
            a = signal(),
            b = signal();
        let chooseA = true;
        const m = f.mount({
            prepare: p => {
                p.read(chooseA ? a.resource : b.resource, undefined);
                return 'same';
            },
        });
        await tick();
        chooseA = false;
        m.invalidate();
        await tick();
        a.emit(9);
        await tick();
        assert.equal(m.stats.passes, 2);
        b.emit(8);
        await tick();
        assert.equal(m.stats.passes, 3);
        assert.equal(m.stats.commits, 3);
        assert.equal(a.closes, 1);
        f.owner.dispose();
    });
    await test('a captured render context cannot add reads after its pass settles', async () => {
        const f = fixture(),
            source = signal();
        let captured!: PassContext;
        f.mount({
            prepare: p => {
                captured = p;
                return 1;
            },
        });
        await tick();
        assert.throws(() => captured.read(source.resource, undefined), /outside an active pass/);
        assert.equal(source.opens, 0);
        f.owner.dispose();
    });
    await test('changes mid-pass cause one successor, stale results never commit', async () => {
        const f = fixture(),
            source = signal();
        const gate = deferred<void>();
        let slow = true;
        const values: number[] = [];
        const m = f.mount({
            prepare: async p => {
                const v = (p.read(source.resource, undefined) as any).value;
                if (slow) await gate.promise;
                return v;
            },
            commit: value => values.push(value),
        });
        await tick();
        source.emit(1);
        source.emit(2);
        slow = false;
        gate.resolve();
        await tick();
        await tick();
        assert.deepEqual(values, [2]);
        assert.equal(m.stats.passes, 2);
        f.owner.dispose();
    });
    await test('async readiness consumed by the pass does not schedule a redundant successor', async () => {
        const f = fixture();
        let sink!: Sink<number>;
        const resource: Resource<void, number> = {
            key: () => '',
            open(_i, next) {
                sink = next;
            },
        };
        const values: number[] = [];
        const m = f.mount({ prepare: p => p.ready(resource, undefined), commit: v => values.push(v) });
        await tick();
        sink.ready(7);
        await tick();
        assert.deepEqual(values, [7]);
        assert.equal(m.stats.passes, 1);
        f.owner.dispose();
    });
    await test('repeated reads in one pass cannot combine two revisions of a value', async () => {
        const f = fixture(),
            source = signal();
        const gate = deferred<void>();
        let slow = true;
        const values: string[] = [];
        const m = f.mount({
            prepare: async p => {
                const first = await p.ready(source.resource, undefined);
                if (slow) await gate.promise;
                const second = (p.read(source.resource, undefined) as any).value;
                return `${first}/${second}`;
            },
            commit: value => values.push(value),
        });
        await tick();
        source.emit(1);
        slow = false;
        gate.resolve();
        await tick();
        await tick();
        assert.deepEqual(values, ['1/1']);
        assert.equal(m.stats.passes, 2);
        f.owner.dispose();
    });
    await test('hidden mounts wait, shown mounts update once, quiet reveal does nothing', async () => {
        const f = fixture(),
            source = signal();
        let hidden = false;
        const m = f.mount({ hidden: () => hidden, prepare: p => (p.read(source.resource, undefined) as any).value });
        await tick();
        hidden = true;
        source.emit(1);
        source.emit(2);
        await tick();
        assert.equal(m.stats.passes, 1);
        hidden = false;
        m.reveal();
        await tick();
        assert.equal(m.stats.passes, 2);
        m.reveal();
        await tick();
        assert.equal(m.stats.passes, 2);
        f.owner.dispose();
    });
    await test('initially hidden mounts do not acquire; detached construction can run immediately', async () => {
        const f = fixture(),
            source = signal();
        let hidden = true;
        const m = f.mount({ hidden: () => hidden, prepare: p => p.read(source.resource, undefined) });
        await tick();
        assert.equal(source.opens, 0);
        hidden = false;
        m.reveal();
        await tick();
        assert.equal(source.opens, 1);
        f.owner.dispose();
    });
    await test('hiding during prepare defers commit until reveal', async () => {
        const f = fixture();
        const gate = deferred<void>();
        let hidden = false,
            slow = true;
        const m = f.mount({
            hidden: () => hidden,
            prepare: async () => {
                if (slow) await gate.promise;
                return 1;
            },
        });
        await tick();
        hidden = true;
        gate.resolve();
        await tick();
        assert.equal(m.stats.commits, 0);
        slow = false;
        hidden = false;
        m.reveal();
        await tick();
        assert.equal(m.stats.commits, 1);
        f.owner.dispose();
    });
    await test('a queued mount that becomes hidden preserves its queued work for reveal', async () => {
        const f = fixture();
        let hidden = false;
        const m = f.mount({ hidden: () => hidden, prepare: () => 1 });
        hidden = true;
        await tick();
        assert.equal(m.stats.passes, 0);
        hidden = false;
        m.reveal();
        await tick();
        assert.equal(m.stats.commits, 1);
        f.owner.dispose();
    });
    await test('candidate cleanup invalidation is retained as one successor', async () => {
        const f = fixture();
        let invalidateOnCleanup = false;
        const m = f.mount({
            prepare: p => {
                p.lifetime.own(() => {
                    if (invalidateOnCleanup) {
                        invalidateOnCleanup = false;
                        m.invalidate();
                    }
                });
                return 1;
            },
        });
        await tick();
        invalidateOnCleanup = true;
        m.invalidate();
        await tick();
        await tick();
        assert.equal(m.stats.passes, 3);
        assert.equal(m.stats.commits, 3);
        f.owner.dispose();
    });
    await test('disposing during commit cannot resurrect a mount', async () => {
        const f = fixture();
        let released = 0;
        const m = f.mount({
            prepare: p => {
                p.lifetime.own(() => released++);
                return 1;
            },
            commit() {
                m.dispose();
            },
        });
        await tick();
        m.invalidate();
        m.reveal();
        await tick();
        assert.equal(m.stats.passes, 1);
        assert.equal(released, 1);
        f.owner.dispose();
    });
    await test('reentrant cleanup cannot run queued work after owner abort', async () => {
        const f = fixture();
        const m = f.mount({
            prepare: p => {
                p.lifetime.own(() => {
                    m.invalidate();
                    void m.run();
                });
                return 1;
            },
        });
        await tick();
        m.invalidate();
        m.dispose();
        await tick();
        assert.equal(m.stats.passes, 1);
        f.owner.dispose();
    });
    await test('unload cancels leases immediately and prevents late async commit', async () => {
        const f = fixture(),
            source = signal();
        const gate = deferred<void>();
        const m = f.mount({
            prepare: async p => {
                p.read(source.resource, undefined);
                await gate.promise;
                return 1;
            },
            commit() {
                assert.fail('late commit');
            },
        });
        await tick();
        m.dispose();
        assert.equal(source.closes, 1);
        gate.resolve();
        await tick();
        f.owner.dispose();
    });
    await test('owned nested mounts and candidate listeners die with their owner', async () => {
        const f = fixture(),
            source = signal();
        let cleanup = 0,
            child: Mount<number> | undefined;
        const parent = f.mount({
            prepare: () => 1,
            commit(_value, scope) {
                child = f.mount({
                    owner: scope,
                    prepare: p => {
                        p.lifetime.own(() => cleanup++);
                        return (p.read(source.resource, undefined) as any).value;
                    },
                });
            },
        });
        await tick();
        await tick();
        parent.dispose();
        assert.equal(cleanup, 1);
        assert.equal(source.closes, 1);
        source.emit(1);
        await tick();
        assert.equal(child!.stats.passes, 1);
        f.owner.dispose();
    });
    await test('dirty parent stages child inputs before shared-resource child evaluation', async () => {
        const f = fixture(),
            source = signal(),
            input = new Cell(0);
        let child: Mount<string> | undefined;
        const values: string[] = [];
        const parent = f.mount({
            prepare: p => (p.read(source.resource, undefined) as any).value,
            commit(value) {
                input.set(value);
                if (!child)
                    child = f.mount({
                        owner: parent.lifetime,
                        parent,
                        prepare: p =>
                            `${(p.read(input.read, undefined) as any).value}/${(p.read(source.resource, undefined) as any).value}`,
                        commit: value => values.push(value),
                    });
            },
        });
        await tick();
        await tick();
        source.emit(1);
        await tick();
        await tick();
        assert.deepEqual(values, ['0/0', '1/1']);
        assert.equal(parent.stats.passes, 2);
        assert.equal(child!.stats.passes, 2);
        f.owner.dispose();
    });
    await test('failure retains last-good scope, retries only on relevant change', async () => {
        const f = fixture(),
            source = signal();
        let cleanup = 0;
        const m = f.mount({
            prepare: p => {
                const value = (p.read(source.resource, undefined) as any).value;
                p.lifetime.own(() => cleanup++);
                if (value === 1) throw new Error('unavailable');
                return value;
            },
        });
        await tick();
        source.emit(1);
        await tick();
        assert.equal(cleanup, 1);
        assert.equal(m.stats.commits, 1);
        source.emit(2);
        await tick();
        assert.equal(cleanup, 2);
        assert.equal(m.stats.commits, 2);
        f.owner.dispose();
    });
    await test('a pass reading fm.a re-evaluates when a changes and stays quiet when only b changes', async () => {
        const f = fixture(),
            vault = notes({ 'Plot.md': { a: 1, b: 1 } }, tick),
            values: unknown[] = [];
        const evaluator = new Evaluator(new Registry(), noteProperty(vault.app)),
            env = { vars: { host: { path: 'Plot.md' } }, imports: {}, namespace: 'vault' };
        const read = { kind: 'expression' as const, code: compileExpression('fm.a'), span: { start: 0, end: 0 } };
        const m = f.mount({ prepare: pass => evaluator.value(read, env, pass), commit: value => values.push(value) });
        await tick();
        vault.set('Plot.md', { a: 1, b: 2 });
        await tick();
        vault.set('Plot.md', { a: 1, c: 3 });
        await tick();
        assert.equal(m.stats.passes, 1);
        vault.set('Plot.md', { a: 4, c: 3 });
        await tick();
        vault.set('Plot.md', { c: 3 });
        await tick();
        assert.deepEqual(values, [1, 4, null]);
        assert.equal(m.stats.passes, 3);
        f.owner.dispose();
        assert.equal(vault.listeners.size, 0);
    });
    await test('a property location writes once per revision, adds a unique value once and follows outside edits', async () => {
        const store = new ResourceStore(),
            vault = notes({ 'Plot.md': { visits: null, mood: 'calm' } }, tick);
        const lease = store.acquire(propertyLocation(vault.app), { path: 'Plot.md', property: 'visits' });
        const handle = () => (lease.snapshot as { value: Handle }).value;
        const first = handle();
        await first.location.commit(first.revision, { op: 'pushUnique', value: '2031-02-03' });
        assert.deepEqual(vault.values('Plot.md'), { visits: ['2031-02-03'], mood: 'calm' });
        const second = handle();
        assert.equal(second.revision, first.revision + 1);
        await second.location.commit(second.revision, { op: 'pushUnique', value: '2031-02-03' });
        assert.deepEqual(vault.values('Plot.md').visits, ['2031-02-03']);
        assert.equal(handle().revision, second.revision);
        await assert.rejects(
            () => first.location.commit(first.revision, { op: 'push', value: 'late' }),
            /Property changed/,
        );
        vault.set('Plot.md', { visits: ['2031-02-03'], mood: 'busy' });
        assert.equal(handle().revision, second.revision);
        vault.set('Plot.md', { visits: ['2031-01-01'], mood: 'busy' });
        assert.equal(handle().revision, second.revision + 1);
        await assert.rejects(
            () => handle().location.commit(handle().revision, { op: 'increment' }),
            /Cannot increment a list/,
        );
        assert.equal(
            store.acquire(propertyLocation(vault.app), { path: 'Missing.md', property: 'visits' }).snapshot.status,
            'failed',
        );
        lease.release();
        store.dispose();
        assert.equal(vault.listeners.size, 0);
    });
    await test('a patch at a path changes that part alone and holds over the patches at a path its location took since it was read; a patch of the whole value and an outside change do not', async () => {
        const store = new ResourceStore(),
            vault = notes(
                {
                    'Log.md': {
                        sets: [
                            { reps: '', done: false },
                            { reps: '8', done: false },
                        ],
                    },
                },
                tick,
            );
        const lease = store.acquire(propertyLocation(vault.app), { path: 'Log.md', property: 'sets' });
        const handle = () => (lease.snapshot as { value: Handle }).value;
        const read = handle(),
            untouched = (read.value as unknown[])[1];
        await Promise.all([
            read.location.commit(read.revision, { op: 'set', path: [0, 'reps'], value: '12' }),
            read.location.commit(read.revision, { op: 'toggle', path: [0, 'done'] }),
        ]);
        assert.deepEqual(vault.values('Log.md').sets, [
            { reps: '12', done: true },
            { reps: '8', done: false },
        ]);
        assert.equal(handle().revision, read.revision + 2);
        assert.equal((handle().value as unknown[])[1], untouched);
        await assert.rejects(() => read.location.commit(read.revision, { op: 'set', value: [] }), /Property changed/);
        await assert.rejects(
            () => read.location.commit(read.revision, { op: 'set', path: [2, 'reps'], value: '1' }),
            /No item at position 2/,
        );
        await assert.rejects(
            () => read.location.commit(read.revision, { op: 'set', path: [0, '__proto__'], value: '1' }),
            /Invalid member name/,
        );
        const whole = handle();
        await whole.location.commit(whole.revision, { op: 'set', value: [{ reps: '5', done: false }] });
        await assert.rejects(
            () => whole.location.commit(whole.revision, { op: 'toggle', path: [0, 'done'] }),
            /Property changed/,
        );
        const before = handle();
        vault.set('Log.md', { sets: [{ reps: '6', done: false }] });
        await assert.rejects(
            () => before.location.commit(before.revision, { op: 'toggle', path: [0, 'done'] }),
            /Property changed/,
        );
        await handle().location.commit(handle().revision, { op: 'toggle', path: [0, 'done'] });
        assert.deepEqual(vault.values('Log.md').sets, [{ reps: '6', done: true }]);
        const earlier = handle();
        await earlier.location.commit(earlier.revision, { op: 'toggle', path: [0, 'done'] });
        const unchanged = handle();
        await unchanged.location.commit(unchanged.revision, { op: 'set', value: unchanged.value });
        assert.equal(handle().revision, unchanged.revision);
        await assert.rejects(() => earlier.location.commit(earlier.revision, { op: 'toggle', path: [0, 'done'] }), {
            message: 'Property changed; retry from its current value',
        });
        lease.release();
        store.dispose();
    });
    await test('a property location takes the metadata cache reporting an earlier write of its own as no change', async () => {
        const store = new ResourceStore(),
            vault = notes({ 'Log.md': { sets: [{ done: false }, { done: false }] } }, tick);
        const lease = store.acquire(propertyLocation(vault.app), { path: 'Log.md', property: 'sets' });
        const handle = () => (lease.snapshot as { value: Handle }).value,
            read = handle();
        const cache = [...vault.listeners];
        vault.listeners.clear();
        await read.location.commit(read.revision, { op: 'toggle', path: [0, 'done'] });
        const first = vault.values('Log.md');
        await read.location.commit(read.revision, { op: 'toggle', path: [1, 'done'] });
        const second = vault.values('Log.md'),
            settled = handle();
        cache.forEach(listener => vault.listeners.add(listener));
        vault.set('Log.md', first);
        assert.equal(handle().revision, settled.revision);
        assert.deepEqual(handle().value, [{ done: true }, { done: true }]);
        vault.set('Log.md', second);
        assert.equal(handle().revision, settled.revision);
        vault.set('Log.md', first);
        assert.equal(handle().revision, settled.revision + 1);
        assert.deepEqual(handle().value, [{ done: true }, { done: false }]);
        lease.release();
        store.dispose();
    });
    await test('a query row reads a property as its location wrote it until the metadata cache reports the write, then as the cache has it', async () => {
        const store = new ResourceStore(),
            vault = notes({ 'Card.md': { status: 'todo' } }, tick);
        let reported: Record<string, unknown> = { status: 'todo' };
        const app = {
            ...vault.app,
            metadataCache: { ...vault.app.metadataCache, getFileCache: () => ({ frontmatter: reported }) },
        };
        const lease = store.acquire(propertyLocation(app), { path: 'Card.md', property: 'status' });
        const handle = () => (lease.snapshot as { value: Handle }).value,
            row = noteRow(app, { file: app.vault.getAbstractFileByPath('Card.md'), value: () => undefined }, new Set());
        const cache = [...vault.listeners];
        vault.listeners.clear();
        await handle().location.commit(handle().revision, { op: 'set', value: 'done' });
        assert.equal(row.status, 'done');
        cache.forEach(listener => vault.listeners.add(listener));
        reported = { status: 'done' };
        vault.set('Card.md', reported);
        reported = { status: 'archived' };
        assert.equal(row.status, 'archived');
        vault.listeners.clear();
        await handle().location.commit(handle().revision, { op: 'set', value: 'todo' });
        assert.equal(row.status, 'todo');
        lease.release();
        store.dispose();
        assert.equal(row.status, 'archived');
    });
    await test('a cell takes patches at a path from one read in turn and refuses one read before a change of its whole value', async () => {
        const cell = new Cell<unknown>({ open: false, tally: { n: 1 } }),
            read = cell.handle();
        await cell.commit(read.revision, { op: 'toggle', path: ['open'] });
        await cell.commit(read.revision, { op: 'increment', path: ['tally', 'n'] });
        assert.deepEqual(cell.value, { open: true, tally: { n: 2 } });
        await assert.rejects(() => cell.commit(read.revision, { op: 'set', value: 1 }), /Location changed/);
        cell.set({ open: false });
        await assert.rejects(() => cell.commit(read.revision, { op: 'toggle', path: ['open'] }), /Location changed/);
    });
    await test('a kept answer is ready the moment a read is acquired; the live answer replaces it and, once shown, the kept copy', () => {
        const texts = memory(),
            scores = kept<number[]>(),
            filed = JSON.stringify(['vault/scores', 'red']);
        texts.texts.set(filed, '[1,2]');
        const store = new ResourceStore({ memory: texts, name: () => 'vault/scores' }),
            lease = store.acquire(scores.resource, 'red');
        assert.deepEqual(lease.snapshot, { status: 'ready', revision: 0, value: [1, 2] });
        assert.equal(scores.opens, 1);
        let notified = 0;
        lease.subscribe(() => notified++);
        scores.sink('red').pending();
        assert.deepEqual([lease.snapshot.status, notified], ['ready', 0]);
        scores.sink('red').ready([1, 2]);
        assert.deepEqual([lease.snapshot.revision, notified], [1, 1]);
        scores.sink('red').ready([1, 2]);
        assert.equal(notified, 1);
        scores.sink('red').ready([3]);
        assert.deepEqual(lease.snapshot, { status: 'ready', revision: 2, value: [3] });
        store.dispose();
        assert.equal(texts.texts.get(filed), '[1,2]');
        const again = new ResourceStore({ memory: texts, name: () => 'vault/scores' }),
            shown = again.acquire(scores.resource, 'red');
        scores.sink('red').ready([3]);
        shown.keep();
        assert.equal(texts.writes, 0);
        again.dispose();
        assert.deepEqual([texts.texts.get(filed), texts.writes], ['[3]', 1]);
    });
    await test('without a kept answer a kept resource is pending as before, and an answer not yet given keeps nothing', () => {
        const texts = memory(),
            scores = kept<number[]>(),
            store = new ResourceStore({ memory: texts, name: () => 'vault/scores' });
        const lease = store.acquire(scores.resource, 'blue');
        assert.deepEqual(lease.snapshot, { status: 'pending', revision: 0 });
        lease.keep();
        scores.sink('blue').ready([5]);
        assert.deepEqual(lease.snapshot, { status: 'ready', revision: 1, value: [5] });
        store.dispose();
        assert.equal(texts.writes, 0);
    });
    await test('kept answers survive a new store over the same memory, through a plain form, and a block paints one in its first pass', async () => {
        class Score {
            constructor(readonly points: number) {}
        }
        const texts = memory(),
            scores = kept<Score>({ plain: score => score.points, revive: points => new Score(points as number) });
        const keeping = { memory: texts, name: () => 'vault/score' };
        const first = new ResourceStore(keeping),
            owner = new Lifetime(),
            painted: unknown[] = [];
        const paint = (store: ResourceStore) =>
            new Mount(store, new Scheduler(), {
                owner,
                commit: value => painted.push(value),
                prepare: pass => {
                    const state = pass.read(scores.resource, 'green');
                    return state.status === 'ready' ? state.value : state.status;
                },
            });
        paint(first);
        await tick();
        scores.sink('green').ready(new Score(7));
        await tick();
        assert.deepEqual(painted, ['pending', new Score(7)]);
        assert.equal(texts.writes, 0);
        owner.dispose();
        first.dispose();
        assert.deepEqual([...texts.texts], [[JSON.stringify(['vault/score', 'green']), '7']]);
        const second = new ResourceStore(keeping),
            later = new Lifetime(),
            shown: unknown[] = [];
        const m = new Mount(second, new Scheduler(), {
            owner: later,
            commit: value => shown.push(value),
            prepare: pass => (pass.read(scores.resource, 'green') as { value: Score }).value,
        });
        await tick();
        assert(shown[0] instanceof Score);
        assert.deepEqual([shown, m.stats.passes], [[new Score(7)], 1]);
        later.dispose();
        second.dispose();
        assert.equal(texts.writes, 1);
    });
    await test('a resource that did not opt in is never kept, nor asked its name', async () => {
        const texts = memory(),
            store = new ResourceStore({
                memory: texts,
                name: () => {
                    throw new Error('asked');
                },
            }),
            source = signal(4),
            owner = new Lifetime();
        const m = new Mount(store, new Scheduler(), {
            owner,
            prepare: pass => pass.read(source.resource, undefined),
            commit() {},
        });
        await tick();
        source.emit(5);
        await tick();
        assert.equal(m.stats.commits, 2);
        owner.dispose();
        store.dispose();
        assert.equal(texts.writes, 0);
    });
    await test('kept answers in local storage: one entry each, the least recently used evicted past the budget, an oversized one never kept', () => {
        const { app, stored } = vaultStorage(),
            third = 'x'.repeat(Math.floor(BUDGET / 3));
        const local = localMemory(app);
        local.set('a', third + 'a');
        local.set('b', third + 'b');
        local.set('c', third.slice(2) + 'c');
        assert.equal(local.get('a'), third + 'a');
        local.set('d', third + 'd');
        assert.deepEqual(
            [local.get('b'), local.get('a')?.slice(-1), local.get('c')?.slice(-1), local.get('d')?.slice(-1)],
            [undefined, 'a', 'c', 'd'],
        );
        local.set('c', 'y'.repeat(BUDGET + 1));
        assert.equal(local.get('c'), undefined);
        assert(![...stored.values()].some(value => value.length > BUDGET));
        const reopened = localMemory(app);
        assert.deepEqual(
            [reopened.get('a')?.slice(-1), reopened.get('b'), reopened.get('c'), reopened.get('d')?.slice(-1)],
            ['a', undefined, undefined, 'd'],
        );
        stored.delete([...stored.keys()].find(key => key.endsWith(':a'))!);
        assert.equal(reopened.get('a'), undefined);
        assert.deepEqual(
            [...stored.keys()]
                .filter(key => !key.endsWith('index'))
                .map(key => key.slice(-1))
                .sort(),
            ['d'],
        );
    });
    await test('header sizes of PNG, GIF, WebP, JPEG and SVG, without decoding; truncated bytes say so', () => {
        assert.deepEqual(headerSize(pngOf(640, 480)), { width: 640, height: 480 });
        assert.equal(headerSize(pngOf(640, 480).subarray(0, 20)), 'short');
        assert.deepEqual(headerSize(bytes('GIF89a', le16(32), le16(16))), { width: 32, height: 16 });
        const riff = (chunk: string, ...data: number[][]) =>
            bytes('RIFF', [0, 0, 0, 0], 'WEBP', chunk, [0, 0, 0, 0], ...data, new Array(8).fill(0));
        assert.deepEqual(headerSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a], le16(300), le16(200))), {
            width: 300,
            height: 200,
        });
        const lossless = (299 | (199 << 14)) >>> 0;
        assert.deepEqual(
            headerSize(
                riff('VP8L', [0x2f, lossless & 255, (lossless >> 8) & 255, (lossless >> 16) & 255, lossless >>> 24]),
            ),
            { width: 300, height: 200 },
        );
        assert.deepEqual(headerSize(riff('VP8X', [0, 0, 0, 0], [0x2b, 0x01, 0], [0xc7, 0, 0])), {
            width: 300,
            height: 200,
        });
        assert.deepEqual(headerSize(jpegOf(4000, 3000)), { width: 4000, height: 3000 });
        assert.deepEqual(headerSize(jpegOf(4000, 3000, 6)), { width: 3000, height: 4000 });
        assert.deepEqual(headerSize(jpegOf(4000, 3000, 3)), { width: 4000, height: 3000 });
        const late = jpegOf(1200, 900, 8, 150000);
        assert.equal(headerSize(late.subarray(0, 65536)), 'short');
        assert.deepEqual(headerSize(late), { width: 900, height: 1200 });
        assert.equal(headerSize(jpegOf(10, 10).subarray(0, 30)), 'short');
        assert.deepEqual(
            headerSize(
                bytes(
                    '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80px" viewBox="0 0 12 8">',
                ),
            ),
            { width: 120, height: 80 },
        );
        assert.equal(
            headerSize(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 8" width="100%">')),
            'unknown',
        );
        assert.equal(headerSize(bytes('BM', new Array(40).fill(1))), 'unknown');
    });
    await test('a media size is answered from the header, kept, and a changed file is a new question with its new answer', async () => {
        const vault = mediaVault(),
            sizes = mediaSize(vault.app),
            store = new ResourceStore();
        vault.write('Pictures/cat.png', pngOf(640, 480), 1);
        const before = sizes.key({ path: 'Pictures/cat.png' }),
            lease = store.acquire(sizes, { path: 'Pictures/cat.png' });
        assert.equal(sizes.kept, true);
        assert.equal(lease.snapshot.status, 'pending');
        await settle();
        assert.deepEqual(lease.snapshot, { status: 'ready', revision: 1, value: { width: 640, height: 480 } });
        vault.write('Pictures/cat.png', pngOf(800, 600), 2);
        assert.notEqual(sizes.key({ path: 'Pictures/cat.png' }), before);
        await settle();
        assert.deepEqual(lease.snapshot, { status: 'ready', revision: 2, value: { width: 800, height: 600 } });
        assert.equal(store.acquire(sizes, { path: 'Notes/plan.md' }).snapshot.status, 'failed');
        lease.release();
        store.dispose();
    });
    await test('a store fills what a kept resource names ahead, with no reader: one input at a time, skipping kept ones, until stopped', async () => {
        const texts = memory(),
            opened: string[] = [],
            closed: string[] = [],
            sinks = new Map<string, Sink<number>>();
        let want!: (input: string) => void, named!: Lifetime;
        const sizes: Resource<string, number> = {
            key: input => input,
            kept: true,
            open(input, sink, lifetime) {
                opened.push(input);
                sinks.set(input, sink);
                lifetime.own(() => closed.push(input));
            },
            ahead(wanted, lifetime) {
                want = wanted;
                named = lifetime;
            },
        };
        texts.texts.set(JSON.stringify(['vault/sizes', 'old']), '1');
        const store = new ResourceStore({ memory: texts, name: () => 'vault/sizes' }),
            stop = store.fill(sizes);
        want('old');
        want('a');
        want('b');
        want('a');
        await settle();
        assert.deepEqual([opened, closed], [['a'], []]);
        sinks.get('a')!.ready(10);
        await settle();
        assert.deepEqual([opened, closed], [['a', 'b'], ['a']]);
        sinks.get('b')!.fail(new Error('unreadable'));
        await settle();
        want('c');
        await settle();
        assert.deepEqual(opened, ['a', 'b', 'c']);
        stop();
        assert(named.disposed);
        await settle();
        assert.deepEqual(closed, ['a', 'b', 'c']);
        want('d');
        sinks.get('c')!.ready(30);
        await settle();
        assert.deepEqual(opened, ['a', 'b', 'c']);
        store.dispose();
        assert.deepEqual([...texts.texts.keys()].map(key => JSON.parse(key)[1]).sort(), ['a', 'old']);
        assert.throws(() => new ResourceStore().fill(sizes), /store that keeps/);
        assert.throws(
            () => new ResourceStore({ memory: texts, name: () => 'x' }).fill({ ...sizes, kept: undefined }),
            /kept resource/,
        );
    });
    await test('media sizes are filled ahead for every image and video at startup and for each one created later, and stop with the store', async () => {
        const vault = mediaVault(),
            texts = memory(),
            sizes = mediaSize(vault.app);
        vault.write('Pictures/cat.png', pngOf(640, 480), 1);
        vault.write('Pictures/dog.jpg', jpegOf(30, 20, 6), 1);
        vault.write('Notes/plan.md', bytes('# Plan'), 1);
        const store = new ResourceStore({ memory: texts, name: () => 'obsidian/mediaSize' });
        store.fill(sizes);
        await settle();
        await settle();
        vault.write('Pictures/new.gif', bytes('GIF89a', le16(5), le16(6)), 3);
        await settle();
        store.dispose();
        const kept = Object.fromEntries(
            [...texts.texts].map(([key, text]) => [JSON.parse(JSON.parse(key)[1])[0], JSON.parse(text)]),
        );
        assert.deepEqual(kept, {
            'Pictures/cat.png': { width: 640, height: 480 },
            'Pictures/dog.jpg': { width: 20, height: 30 },
            'Pictures/new.gif': { width: 5, height: 6 },
        });
        assert.equal(vault.listeners.size, 0);
    });
    await test('the tasks and a section of a note are kept, read from its body and read again when it changes, a stale read never landing', async () => {
        const file = new TFile();
        file.path = 'Days/2031-05-06.md';
        let text = '# Tasks\n- [x] Sow\n- [ ] Weed\n# Journal\nSunny.';
        const reads: ((value: string) => void)[] = [],
            listeners = new Set<(changed: TFile) => void>();
        const headings = () =>
            text
                .split('\n')
                .flatMap((line, at) =>
                    line.startsWith('# ')
                        ? [{ level: 1, heading: line.slice(2), position: { start: { line: at } } }]
                        : [],
                );
        const app: any = {
            vault: {
                getAbstractFileByPath: (path: string) => (path === file.path ? file : null),
                cachedRead: () => new Promise<string>(resolve => reads.push(resolve)),
            },
            metadataCache: {
                getFileCache: () => ({ headings: headings() }),
                on: (_event: string, notify: (changed: TFile) => void) => {
                    listeners.add(notify);
                    return notify;
                },
                offref: (notify: (changed: TFile) => void) => listeners.delete(notify),
            },
        };
        const tasks = noteTasks(app),
            section = noteSection(app),
            store = new ResourceStore();
        assert.equal(tasks.kept, true);
        assert.equal(section.kept, true);
        const listed = store.acquire(tasks, { path: file.path, section: '# Tasks' }),
            journal = store.acquire(section, { path: file.path, heading: '# Journal' });
        reads.splice(0).forEach(resolve => resolve(text));
        await tick();
        assert.deepEqual(listed.snapshot, {
            status: 'ready',
            revision: 1,
            value: [
                { text: 'Sow', done: true, heading: null, indent: 0 },
                { text: 'Weed', done: false, heading: null, indent: 0 },
            ],
        });
        assert.deepEqual(journal.snapshot, { status: 'ready', revision: 1, value: 'Sunny.' });
        text = '# Tasks\n- [x] Sow\n- [x] Weed\n# Journal\nRain.';
        listeners.forEach(notify => notify(new TFile()));
        assert.equal(reads.length, 0);
        listeners.forEach(notify => notify(file));
        listeners.forEach(notify => notify(file));
        const [staleTasks, staleJournal, ...fresh] = reads.splice(0);
        fresh.forEach(resolve => resolve(text));
        await tick();
        staleTasks('# Tasks\n- [ ] Stale');
        staleJournal('# Journal\nStale.');
        await tick();
        assert.deepEqual(listed.snapshot.status === 'ready' && listed.snapshot.value.map(task => task.done), [
            true,
            true,
        ]);
        assert.deepEqual(journal.snapshot.status === 'ready' && journal.snapshot.value, 'Rain.');
        assert.equal(store.acquire(tasks, { path: file.path }).snapshot.status, 'pending');
        assert.equal(store.acquire(tasks, { path: 'Days/missing.md' }).snapshot.status, 'failed');
        store.dispose();
        assert.equal(listeners.size, 0);
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
