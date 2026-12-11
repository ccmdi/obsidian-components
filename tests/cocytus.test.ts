import { test } from 'node:test';
import { strict as assert } from 'assert';
import { baseQueries } from './fixtures';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Lease, ResourceStore } from '../src/markup/kernel/resources';
import { disposeAllFeeds } from '../src/markup/adapters/obsidian/bases';
import { Registry } from '../src/markup/view/registry';
import { completions, NoteCompletions, ticked } from '../recipes/cocytus/completions';
import { TFile } from './mocks/obsidian';
import { builtins } from './builtins';
import { mountBlock } from './mount';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const HOUR = 60 * 60 * 1000,
    DAY = 24 * HOUR;
const midnight = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
const today = { start: midnight, end: midnight + DAY, query: 'file.inFolder("Plots")' },
    yesterday = { ...today, start: midnight - DAY, end: midnight };

const note = (path: string) => Object.assign(new TFile(), { path, basename: path.replace(/^.*\/|\.md$/g, '') });

/** A vault whose notes are texts, whose query `file.inFolder("Plots")` matches the notes in `matched`, and whose Cocytus records the versions it is given. */
function vault(recorded: { path: string; time: number; text: string }[] | null) {
    const bodies: Record<string, string> = {},
        files: Record<string, TFile> = {},
        matched: TFile[] = [],
        recordings = new Set<() => void>();
    const base = Object.assign(new TFile(), { path: 'Plots.base', basename: 'Plots', extension: 'base' });
    const versions = recorded ?? [],
        asked = { changes: 0 };
    const history = {
        changes: async (from: number, to: number) =>
            (asked.changes++, versions)
                .filter(version => version.time >= from && version.time < to)
                .map(version => ({
                    path: version.path,
                    time: version.time,
                    read: async () => version.text,
                    previous: async () =>
                        versions.filter(other => other.path === version.path && other.time < version.time).pop()
                            ?.text ?? null,
                })),
        onChange: (callback: () => void) => {
            recordings.add(callback);
            return () => recordings.delete(callback);
        },
    };
    const { app, changed, controllers } = baseQueries({
        base,
        matches: query => (query === today.query ? matched : []),
        read: async file => bodies[file.path],
    });
    app.plugins = { plugins: recorded ? { cocytus: { api: history } } : {} };
    return {
        app,
        asked,
        /** Writes a note as Obsidian saves it: the text, then the metadata cache's changed event. */
        write(path: string, text: string, counted = true) {
            files[path] ??= note(path);
            if (counted && !matched.includes(files[path])) {
                matched.push(files[path]);
                controllers.forEach(controller => controller.update());
            }
            bodies[path] = text;
            changed.forEach(notify => notify(files[path]));
        },
        record(path: string, time: number, text: string) {
            versions.push({ path, time, text });
            recordings.forEach(notify => notify());
        },
        listening: () => changed.size + recordings.size,
    };
}

/** The answer a lease settles on once `when` holds of it, within `within` ms. */
async function answer(
    lease: Lease<NoteCompletions[]>,
    when: (notes: NoteCompletions[]) => boolean = () => true,
    within = 2000,
): Promise<NoteCompletions[]> {
    for (const asked = Date.now(); Date.now() - asked < within; await wait(5)) {
        const state = lease.snapshot;
        if (state.status === 'ready' && when(state.value)) return state.value;
    }
    throw new Error(`no answer: ${JSON.stringify(lease.snapshot)}`);
}
/** Sooner than the query's feed relays a note's change. */
const AT_ONCE = 60;

async function main() {
    const global = globalThis as any;
    global.window = { setTimeout, clearTimeout };
    global.document = { body: { createDiv: () => ({ style: {}, remove() {} }) } };

    await test('the done rule: a task ticked from open counts once in the order ticked, an untick takes it back, and one first seen ticked counts', () => {
        assert.deepEqual(ticked([null, '- [ ] water\n', '- [x] water\n']), ['water']);
        assert.deepEqual(ticked(['- [ ] a\n- [ ] b', '- [x] b\n- [ ] a', '- [x] b\n- [x] a']), ['b', 'a']);
        assert.deepEqual(ticked(['- [ ] a', '- [x] a', '- [ ] a']), []);
        assert.deepEqual(ticked(['- [ ] a', '- [x] a', '- [ ] a', '- [x] a']), ['a']);
        assert.deepEqual(ticked([null, '- [x] filed done']), ['filed done']);
        assert.deepEqual(ticked(['- [ ] a', '- [ ] a\n- [x] new done']), ['new done']);
        assert.deepEqual(ticked(['- [x] done before', '- [x] done before\n- [ ] a']), []);
        assert.deepEqual(ticked(['* [/] star  ', '  * [X] star']), ['star']);
        assert.deepEqual(ticked(['- [-] dropped', '- [x] dropped', '- [>] moved']), []);
        assert.deepEqual(ticked(['- [ ] a']), []);
    });

    await test('today counts a tick since the last recorded version at once, a task created ticked too, and takes back an untick; earlier days come from the history alone', async () => {
        const v = vault([
            { path: 'Plots/Garden.md', time: midnight - 2 * DAY, text: '- [ ] Water\n- [ ] Weed\n- [ ] Prune' },
            { path: 'Plots/Garden.md', time: midnight - DAY + 9 * HOUR, text: '- [ ] Water\n- [ ] Weed\n- [x] Prune' },
        ]);
        v.write('Plots/Garden.md', '- [ ] Water\n- [ ] Weed\n- [x] Prune');
        v.write('Plots/Pond.md', '- [x] Skim');
        const store = new ResourceStore(),
            resource = completions(v.app);
        assert.equal(resource.kept, true);
        const now = store.acquire(resource, today),
            before = store.acquire(resource, yesterday);
        try {
            assert.deepEqual(await answer(before, notes => notes.length > 0), [
                { path: 'Plots/Garden.md', tasks: ['Prune'] },
            ]);
            assert.deepEqual(await answer(now, notes => notes.length > 0), [
                { path: 'Plots/Pond.md', tasks: ['Skim'] },
            ]);
            const asked = v.asked.changes;
            v.write('Plots/Garden.md', '- [x] Water\n- [ ] Weed\n- [x] Prune');
            assert.deepEqual(await answer(now, notes => notes.length > 1, AT_ONCE), [
                { path: 'Plots/Garden.md', tasks: ['Water'] },
                { path: 'Plots/Pond.md', tasks: ['Skim'] },
            ]);
            v.write('Plots/Garden.md', '- [x] Water\n- [ ] Weed\n- [x] Prune\n- [x] Mulch');
            assert.deepEqual((await answer(now, notes => notes[0].tasks.length > 1, AT_ONCE))[0], {
                path: 'Plots/Garden.md',
                tasks: ['Water', 'Mulch'],
            });
            v.write('Plots/Garden.md', '- [ ] Water\n- [ ] Weed\n- [x] Prune\n- [x] Mulch');
            assert.deepEqual((await answer(now, notes => notes[0].tasks.length === 1, AT_ONCE))[0], {
                path: 'Plots/Garden.md',
                tasks: ['Mulch'],
            });
            await wait(200);
            assert.equal(v.asked.changes, asked);
            v.record('Plots/Garden.md', midnight + HOUR, '- [ ] Water\n- [ ] Weed\n- [x] Prune\n- [x] Mulch');
            await wait(100);
            assert.deepEqual(await answer(now), [
                { path: 'Plots/Garden.md', tasks: ['Mulch'] },
                { path: 'Plots/Pond.md', tasks: ['Skim'] },
            ]);
            v.write('Plots/Garden.md', '- [ ] Water\n- [ ] Weed\n- [x] Prune\n- [ ] Mulch');
            assert.deepEqual(await answer(now, notes => notes.length === 1, AT_ONCE), [
                { path: 'Plots/Pond.md', tasks: ['Skim'] },
            ]);
            v.write('Shed/Tools.md', '- [x] Oil', false);
            await wait(100);
            assert.deepEqual(await answer(now), [{ path: 'Plots/Pond.md', tasks: ['Skim'] }]);
            assert.deepEqual(await answer(before), [{ path: 'Plots/Garden.md', tasks: ['Prune'] }]);
        } finally {
            now.release();
            before.release();
            store.dispose();
            disposeAllFeeds();
        }
        assert.equal(v.listening(), 0);
    });

    await test('without Cocytus or over a window holding no time every day answers none, listening to nothing; a query that is not text fails', async () => {
        const bare = vault(null),
            store = new ResourceStore(),
            resource = completions(bare.app);
        bare.write('Plots/Pond.md', '- [x] Skim');
        assert.deepEqual(store.acquire(resource, today).snapshot, { status: 'ready', revision: 1, value: [] });
        const v = vault([]),
            recorded = completions(v.app);
        for (const window of [
            { ...today, start: today.end },
            { ...today, start: NaN },
            { ...today, end: null as unknown as number },
        ])
            assert.deepEqual(store.acquire(recorded, window).snapshot, { status: 'ready', revision: 1, value: [] });
        assert.equal(store.acquire(recorded, { ...today, query: 3 as unknown as string }).snapshot.status, 'failed');
        assert.equal(bare.listening() + v.listening(), 0);
        store.dispose();
    });

    await test('a timeline day reading the done lists inside a Boundary with an empty error shows nothing, and no error, while the package is not installed', async () => {
        const registry = new Registry(),
            store = new ResourceStore(),
            owner = new Lifetime();
        builtins(registry);
        const markup =
            '<html:p>day</html:p><Boundary><Read name="done" from="cocytus/completions" start={1} end={2} query="q"/><timeline-done notes={done}/><template:error/></Boundary>';
        const { el } = mountBlock(
            { registry, store, owner, properties: { key: () => '', open: () => {} } },
            { path: 'Home.md', text: markup },
        );
        await wait(25);
        assert.equal(el.innerHTML, '<p>day</p>');
        owner.dispose();
        store.dispose();
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
