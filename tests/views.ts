import { strict as assert } from 'assert';
import { notes as vault, records } from './fixtures';
import { Cell } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore } from '../src/markup/kernel/resources';
import { NoteProperty } from '../src/markup/view/evaluate';
import { Made, NodeDriver } from '../src/markup/view/model';
import { Registry } from '../src/markup/view/registry';
import { positional, pure, PureFunction } from '../src/markup/pure';
import { installPackage } from '../src/markup/package';
import { values } from '../src/markup/standard/values';
import { time } from '../src/markup/standard/time';
import { Scripts } from '../src/markup/adapters/obsidian/scripts';
import { chartElement, ChartLibrary, CHART_JS, chartLibrary } from '../src/markup/adapters/obsidian/chart';
import { LinkedPage, linkStatistics } from '../src/markup/adapters/obsidian/links';
import { propertyLocation } from '../src/markup/adapters/obsidian/properties';
import { TFile } from './mocks/obsidian';
import { builtins } from './builtins';
import { mountBlock } from './mount';

type Test = (name: string, run: () => void | Promise<void>) => Promise<void>;
const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0));
};
const call = (fn: PureFunction, ...args: unknown[]): any => positional(fn, args);

/** A registry with the standard package, a store, and blocks mounted for a host note into fake elements. */
export function harness() {
    const registry = new Registry(),
        store = new ResourceStore(),
        owner = new Lifetime();
    builtins(registry);
    const properties: Resource<NoteProperty, unknown> = {
        key: input => JSON.stringify(input),
        open: (_input, sink) => sink.ready(null),
    };
    const mount = (markup: string, path = 'Host.md') => {
        const scope = owner.child();
        const { el, doc } = mountBlock(
            { registry, store, owner: scope, properties },
            { path: 'Block.md', text: markup },
            path,
        );
        return { el, doc, scope };
    };
    /** Registers an element as a package does, under its namespaced id. */
    const element = (id: string, driver: NodeDriver) => {
        const [namespace, name] = id.split('/');
        installPackage(registry, { namespace, sources: [], elements: { [name]: driver } }, () => () => {});
    };
    return {
        registry,
        store,
        owner,
        mount,
        element,
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}
/** An element made by a counting driver: a `b` holding its text, kept up to date in place when `update` is given. */
function counting(updates: boolean) {
    const log: string[] = [];
    const driver: NodeDriver = {
        args: { text: { type: 'string', required: true, params: {} } },
        make(props, owner, doc) {
            const node = doc.createElement('b');
            node.setAttribute('title', String(props.text));
            log.push(`make ${props.text}`);
            owner.own(() => log.push(`dispose ${node.getAttribute('title')}`));
            const made: Made = updates
                ? {
                      node,
                      update: next => {
                          node.setAttribute('title', String(next.text));
                          log.push(`update ${next.text}`);
                      },
                  }
                : { node };
            return made;
        },
    };
    return { driver, log };
}
/** A Chart.js stand-in recording what it is made with and asked to do. */
function fakeCharts() {
    const charts: { canvas: unknown; configuration: Record<string, any>; updates: number; destroyed: boolean }[] = [];
    const Chart = class {
        record: (typeof charts)[number];
        constructor(canvas: unknown, configuration: Record<string, any>) {
            this.record = { canvas, configuration, updates: 0, destroyed: false };
            charts.push(this.record);
        }
        get data() {
            return this.record.configuration.data;
        }
        set data(data) {
            this.record.configuration.data = data;
        }
        update() {
            this.record.updates++;
        }
        destroy() {
            this.record.destroyed = true;
        }
    } as unknown as ChartLibrary;
    return { Chart, charts };
}
const page = (path: string, links: [string, boolean][] = [], parts: Partial<LinkedPage> = {}): LinkedPage => ({
    path,
    basename: path.split('/').pop()!.replace(/\.md$/, ''),
    size: 0,
    mtime: 0,
    tags: 0,
    links: links.map(([link, resolved]) => ({ link, resolved })),
    ...parts,
});

export async function views(test: Test): Promise<void> {
    await test('a host-made element is made once in place with no wrapper, updated in place on new arguments only, and disposed with its block', async () => {
        const h = harness(),
            live = counting(true),
            fixed = counting(false),
            text = new Cell('a'),
            tick = new Cell(0),
            shown = new Cell(true);
        h.element('vault/live', live.driver);
        h.element('vault/fixed', fixed.driver);
        h.registry.resources.set('vault/text', text.read);
        h.registry.resources.set('vault/tick', tick.read);
        h.registry.resources.set('vault/shown', shown.read);
        const { el, scope } = h.mount(
            '<Read name="t" from="text"/><Read name="n" from="tick"/><Read name="s" from="shown"/><html:p>{n}<Choose when={s}><live text={t}/><fixed text={t}/></Choose></html:p>',
        );
        await settle();
        assert.equal(el.innerHTML, '<p>0<b title="a"></b><b title="a"></b></p>');
        const [first] = el.elements().filter(node => node.localName === 'b');
        tick.set(1);
        await settle();
        assert.deepEqual([live.log, fixed.log], [['make a'], ['make a']]);
        text.set('b');
        await settle();
        assert.equal(el.innerHTML, '<p>1<b title="b"></b><b title="b"></b></p>');
        assert.equal(el.elements().filter(node => node.localName === 'b')[0], first);
        assert.deepEqual(
            [live.log, fixed.log],
            [
                ['make a', 'update b'],
                ['make a', 'dispose a', 'make b'],
            ],
        );
        shown.set(false);
        await settle();
        assert.equal(el.innerHTML, '<p>1</p>');
        assert.deepEqual([live.log.at(-1), fixed.log.at(-1)], ['dispose b', 'dispose b']);
        shown.set(true);
        await settle();
        scope.dispose();
        assert.deepEqual(
            [live.log.slice(-2), fixed.log.slice(-2)],
            [
                ['make b', 'dispose b'],
                ['make b', 'dispose b'],
            ],
        );
        h.dispose();
    });
    await test('a script is loaded once for everyone who asks in a document, and asked for again after a failed load', async () => {
        const appended: any[] = [];
        const doc: any = {
            head: { appendChild: (script: any) => appended.push(script) },
            createElement: () => {
                const listeners = new Map<string, () => void>();
                return {
                    src: '',
                    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
                    fire: (name: string) => listeners.get(name)!(),
                    remove() {
                        appended.splice(appended.indexOf(this), 1);
                    },
                };
            },
        };
        const scripts = new Scripts(),
            first = scripts.load('https://example.org/a.js', doc),
            second = scripts.load('https://example.org/a.js', doc);
        assert.equal(first, second);
        assert.equal(appended.length, 1);
        assert.equal(appended[0].src, 'https://example.org/a.js');
        appended[0].fire('error');
        await assert.rejects(first, /Failed to load script/);
        assert.equal(appended.length, 0);
        const retry = scripts.load('https://example.org/a.js', doc);
        assert.notEqual(retry, first);
        assert.equal(appended.length, 1);
        appended[0].fire('load');
        await retry;
        assert.equal(scripts.load('https://example.org/a.js', doc), retry);
        assert.equal(appended.length, 1);
        const other: any = { ...doc, head: { appendChild: (script: any) => appended.push(script) } };
        void scripts.load('https://example.org/a.js', other);
        assert.equal(appended.length, 2);
    });
    await test('the chart library is the one on the window, else the pinned Chart.js once loaded there', async () => {
        const { Chart } = fakeCharts(),
            asked: string[] = [];
        const scripts = {
            load: async (url: string, doc: any) => {
                asked.push(url);
                doc.defaultView.Chart = Chart;
            },
        } as unknown as Scripts;
        assert.equal(chartLibrary(scripts)({ defaultView: { Chart } } as any), Chart);
        assert.deepEqual(asked, []);
        const doc: any = { defaultView: {} },
            found = chartLibrary(scripts)(doc);
        assert(found instanceof Promise);
        assert.equal(await found, Chart);
        assert.deepEqual(asked, [CHART_JS]);
        assert.match(CHART_JS, /chart\.js@4\.\d+\.\d+\//);
    });
    await test('days are counted per local day over a range, both ends in, a date that is no date counted nowhere', () => {
        const days = call(
            time.dayCounts,
            [
                ['2030-03-08', '2030-03-10'],
                '2030-03-10',
                null,
                'not a date',
                new Date(2030, 2, 8, 23, 30).toISOString(),
                ['2030-03-12'],
            ],
            '2030-03-08',
            '2030-03-11',
        ) as any[];
        assert.deepEqual(days, [
            { day: '2030-03-08', label: 'Mar 8', count: 2 },
            { day: '2030-03-09', label: 'Mar 9', count: 0 },
            { day: '2030-03-10', label: 'Mar 10', count: 2 },
            { day: '2030-03-11', label: 'Mar 11', count: 0 },
        ]);
        assert.deepEqual(
            call(time.dayCounts, [], '2030-03-31', '2030-04-01').map((day: any) => day.label),
            ['Mar 31', 'Apr 1'],
        );
        for (const [start, end] of [
            ['', '2030-03-01'],
            ['2030-03-02', '2030-03-01'],
            ['someday', 'never'],
        ])
            assert.deepEqual(call(time.dayCounts, [], start, end), []);
    });
    await test('the chart element draws one series over its labels on a canvas sized ahead, redraws in place, retypes anew and goes with its block', async () => {
        const h = harness(),
            { Chart, charts } = fakeCharts(),
            counts = new Cell([1, 5, 2]),
            kind = new Cell('bar');
        h.element(
            'vault/chart',
            chartElement(() => Chart),
        );
        h.registry.resources.set('vault/counts', counts.read);
        h.registry.resources.set('vault/kind', kind.read);
        h.registry.resources.set('vault/names', new Cell(['a', 'b', 'c']).read);
        const { el, scope } = h.mount(
            '<Read name="c" from="counts"/><Read name="k" from="kind"/><Read name="names" from="names"/><html:div class="box"><chart type={k} label="Runs" labels={names} values={c} threshold={2}/></html:div>',
        );
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="box"><canvas width="300" style="display: block; box-sizing: border-box"></canvas></div>',
        );
        assert.equal(charts.length, 1);
        assert.deepEqual(charts[0].configuration, {
            type: 'bar',
            data: {
                labels: ['a', 'b', 'c'],
                datasets: [
                    {
                        label: 'Runs',
                        data: [1, 5, 2],
                        backgroundColor: [
                            'rgba(54, 162, 235, 0.8)',
                            'rgba(75, 192, 192, 0.8)',
                            'rgba(75, 192, 192, 0.8)',
                        ],
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: { y: { beginAtZero: true, grid: { color: 'rgba(255, 255, 255, 0.1)' } } },
            },
        });
        assert.equal(charts[0].canvas, el.elements()[1]);
        counts.set([0, 0, 9]);
        await settle();
        assert.equal(charts.length, 1);
        assert.equal(charts[0].updates, 1);
        assert.deepEqual(charts[0].configuration.data.datasets[0].data, [0, 0, 9]);
        kind.set('line');
        await settle();
        assert.equal(charts.length, 2);
        assert(charts[0].destroyed);
        assert.equal(charts[1].configuration.type, 'line');
        scope.dispose();
        assert(charts[1].destroyed);
        h.dispose();
    });
    await test('a chart whose library arrives later draws then with the latest values, one colour without a threshold, and not at all once gone', async () => {
        const h = harness(),
            { Chart, charts } = fakeCharts(),
            counts = new Cell([1]);
        let arrive!: (library: ChartLibrary) => void;
        const library = new Promise<ChartLibrary>(resolve => (arrive = resolve));
        h.element(
            'vault/chart',
            chartElement(() => library),
        );
        h.registry.resources.set('vault/counts', counts.read);
        const { scope } = h.mount(
            '<Read name="c" from="counts"/><chart type="bar" label="Runs" labels={list("a")} values={c}/>',
        );
        await settle();
        counts.set([4]);
        await settle();
        assert.equal(charts.length, 0);
        arrive(Chart);
        await settle();
        assert.equal(charts.length, 1);
        assert.deepEqual(charts[0].configuration.data.datasets[0], {
            label: 'Runs',
            data: [4],
            backgroundColor: 'rgba(54, 162, 235, 0.8)',
        });
        const late = harness();
        let later!: (library: ChartLibrary) => void;
        late.element(
            'vault/chart',
            chartElement(() => new Promise<ChartLibrary>(resolve => (later = resolve))),
        );
        const gone = late.mount('<chart type="bar" label="Runs" labels={list("a")} values={list(1)}/>');
        await settle();
        gone.scope.dispose();
        later(Chart);
        await settle();
        assert.equal(charts.length, 1);
        scope.dispose();
        h.dispose();
        late.dispose();
    });
    await test("a chart whose library fails to load shows the block's error line after what it drew, and nothing once its block is gone", async () => {
        const h = harness();
        let fail!: (error: Error) => void;
        h.element(
            'vault/chart',
            chartElement(() => new Promise<ChartLibrary>((_, reject) => (fail = reject))),
        );
        const { el } = h.mount(
            '<html:div class="box"><chart type="bar" label="Runs" labels={list("a")} values={list(1)}/></html:div>',
        );
        await settle();
        fail(new Error('Chart.js did not load'));
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="box"><canvas width="300" style="display: block; box-sizing: border-box"></canvas></div><div role="alert" class="component-error">Chart.js did not load</div>',
        );
        const gone = harness();
        let late!: (error: Error) => void;
        gone.element(
            'vault/chart',
            chartElement(() => new Promise<ChartLibrary>((_, reject) => (late = reject))),
        );
        const block = gone.mount('<chart type="bar" label="Runs" labels={list("a")} values={list(1)}/>');
        await settle();
        block.scope.dispose();
        late(new Error('Chart.js did not load'));
        await settle();
        assert.equal(block.el.innerHTML, '');
        h.dispose();
        gone.dispose();
    });
    await test("time left counts the whole units left once the clock's tick has begun, and none from the target on", () => {
        const target = new Date(2031, 1, 3).getTime(),
            second = 1000,
            minute = 60 * second,
            day = 24 * 60 * minute;
        assert.deepEqual(call(time.timeLeft, target, target - 2 * day - 3 * 60 * minute - 4 * minute - 5 * second), {
            days: 2,
            hours: 3,
            minutes: 4,
            seconds: 4,
        });
        assert.deepEqual(call(time.timeLeft, target, target - day), { days: 0, hours: 23, minutes: 59, seconds: 59 });
        assert.deepEqual(call(time.timeLeft, target, target - day - 1), { days: 1, hours: 0, minutes: 0, seconds: 0 });
        assert.deepEqual(call(time.timeLeft, target, target - 1), { days: 0, hours: 0, minutes: 0, seconds: 0 });
        for (const now of [target, target + 1, target + day]) assert.equal(call(time.timeLeft, target, now), null);
    });
    await test('stat-chart counts the matched notes per day of its range and writes a changed date to the property of its host note', async () => {
        const h = harness(),
            { Chart, charts } = fakeCharts(),
            notes = vault({ 'Logs/Track.md': { begin: '2030-03-08', finish: '2030-03-10' } });
        const rows = new Cell([
                { path: 'Runs/One.md', done: ['2030-03-08', '2030-03-09'] },
                { path: 'Runs/Two.md', done: '2030-03-09' },
                { path: 'Runs/Three.md' },
            ]),
            queries: string[] = [];
        h.element(
            'obsidian/chart',
            chartElement(() => Chart),
        );
        h.registry.resources.set('obsidian/rows', {
            key: input => input.query,
            open: (input: { query: string }, sink, lifetime) => {
                queries.push(input.query);
                rows.read.open(undefined, sink, lifetime);
            },
        });
        h.registry.resources.set('obsidian/propertyLocation', propertyLocation(notes.app));
        const { el } = h.mount(
            '<Read name="start" from="obsidian/propertyLocation" path={host.path} property="begin"/><Read name="end" from="obsidian/propertyLocation" path={host.path} property="finish"/>' +
                '<stat-chart query="file.inFolder(&quot;Runs&quot;)" field="done" startDate={start} endDate={end} threshold={2}/>',
            'Logs/Track.md',
        );
        await settle();
        assert.deepEqual(queries, ['file.inFolder("Runs")']);
        // The fake document keeps the unitless height a browser drops, as it dropped the old one.
        assert.equal(
            el.innerHTML,
            '<div class="stat-chart-container"><div class="stat-chart-filters"><input type="date" value="2030-03-08"></input> to <input type="date" value="2030-03-10"></input></div>' +
                '<div class="stat-chart" style="height: 400"><canvas width="300" style="display: block; box-sizing: border-box"></canvas></div></div>',
        );
        assert.deepEqual(charts[0].configuration.data, {
            labels: ['Mar 8', 'Mar 9', 'Mar 10'],
            datasets: [
                {
                    label: 'Chart',
                    data: [1, 2, 0],
                    backgroundColor: ['rgba(54, 162, 235, 0.8)', 'rgba(75, 192, 192, 0.8)', 'rgba(54, 162, 235, 0.8)'],
                },
            ],
        });
        const [, endInput] = el.elements().filter(node => node.localName === 'input');
        endInput.dispatch('change', { target: { type: 'date', value: '2030-03-11' } });
        await settle();
        assert.deepEqual(notes.values('Logs/Track.md'), { begin: '2030-03-08', finish: '2030-03-11' });
        assert.equal(charts.length, 1);
        assert.deepEqual(charts[0].configuration.data.labels, ['Mar 8', 'Mar 9', 'Mar 10', 'Mar 11']);
        rows.set([...rows.value, { path: 'Runs/Four.md', done: '2030-03-11' }]);
        await settle();
        assert.deepEqual(charts[0].configuration.data.datasets[0].data, [1, 2, 0, 1]);
        h.dispose();
    });
    await test('link statistics count links in and out, the names linked that resolve to nothing, and each category, with zero notes too', () => {
        const pages = [
            page(
                'Topics/Hub.md',
                [
                    ['Topics/Leaf', true],
                    ['Topics/Leaf', true],
                    ['Topics/Other', true],
                    ['Ghost', false],
                    ['Ghost.md', false],
                    ['Shade', false],
                    ['Topics/Leaf', true],
                    ['Topics/Other', true],
                ],
                { size: 1500, mtime: 1000, tags: 2 },
            ),
            page('Topics/Leaf.md', [], { size: 120, mtime: 9_000_000_000 }),
            page('Topics/Other.md', [], { size: 0 }),
            page('Topics/Alone.md', [], { size: 300 }),
        ];
        pages[0].links[5].displayText = 'Shadow';
        const resolved = {
            'Topics/Hub.md': { 'Topics/Leaf.md': 3, 'Topics/Other.md': 2 },
            'Elsewhere/Far.md': { 'Topics/Alone.md': 1 },
            'Topics/Leaf.md': { 'Topics/Hub.md': 4 },
        };
        const stats = linkStatistics('Topics', pages, resolved, 9_000_000_000 + 1000);
        const names = (list: { file: string }[]) => list.map(entry => entry.file);
        assert.equal(stats.totalPages, 4);
        assert.deepEqual(stats.linkCounts[0], {
            file: 'Hub',
            link: 'Hub',
            outlinks: 8,
            internalOutlinks: 5,
            unresolvedOutlinks: 3,
            inlinks: 4,
            tags: 2,
            size: 1500,
        });
        assert.deepEqual(stats.topMissingLinks, [
            { name: 'Ghost', count: 2 },
            { name: 'Shadow', count: 1 },
        ]);
        assert.deepEqual([stats.totalOutlinks, stats.totalInternalLinks, stats.totalUnresolvedLinks], [8, 5, 3]);
        assert.deepEqual(
            [
                names(stats.islands),
                names(stats.wellConnected),
                names(stats.hubs),
                names(stats.authorities),
                names(stats.deadEnds),
                names(stats.orphans),
            ],
            [['Alone'], ['Hub'], ['Hub'], ['Hub', 'Leaf'], ['Leaf', 'Other'], []],
        );
        assert.deepEqual(
            [names(stats.notesWithContent), stats.substantialNotes, stats.shortNotes, stats.developedNotes],
            [['Hub', 'Leaf', 'Alone'], 1, 1, 2],
        );
        assert.deepEqual(
            [
                stats.recentlyActive,
                stats.staleNotes,
                stats.totalTags,
                stats.taggedNotes,
                stats.totalSize,
                stats.avgSize,
            ],
            [1, 3, 2, 1, 1920, 480],
        );
        assert.equal(linkStatistics('', pages, resolved, 0).linkCounts[3].inlinks, 1);
        assert.deepEqual(linkStatistics('Nowhere', [], resolved, 0), {
            totalPages: 0,
            linkCounts: [],
            topMissingLinks: [],
            totalOutlinks: 0,
            totalInternalLinks: 0,
            totalUnresolvedLinks: 0,
            islands: [],
            wellConnected: [],
            hubs: [],
            authorities: [],
            deadEnds: [],
            orphans: [],
            notesWithContent: [],
            substantialNotes: 0,
            shortNotes: 0,
            developedNotes: 0,
            recentlyActive: 0,
            staleNotes: 0,
            totalTags: 0,
            taggedNotes: 0,
            totalSize: 0,
            avgSize: 0,
        });
    });
    const card = (color: string, title: string, value: string, suffix: string, subtitle: string) =>
        `<div class="c-card" style="border-left-color: ${color}"><strong class="c-card-title" style="color: ${color}">${title}</strong><br></br><span class="c-card-value">${value}</span> ${suffix}<br></br><small class="c-card-subtitle">${subtitle}</small></div>`;
    const analyticsHarness = (stats: unknown) => {
        const h = harness(),
            rendered: unknown[] = [];
        h.registry.resources.set('obsidian/linkStats', {
            key: input => input.folder,
            open: (_input: { folder: string }, sink) => sink.ready(stats),
        });
        h.registry.functions.set(
            'obsidian/searchUrl',
            pure(['query'], ({ query }) => `search:${query}`),
        );
        h.element('obsidian/markdown', {
            args: {
                text: { type: 'string', required: true, params: {} },
                source: { type: 'string', required: false, params: {} },
            },
            make: (props, _owner, doc) => {
                rendered.push(props);
                const span = doc.createElement('span');
                span.setAttribute('class', 'md');
                return { node: span };
            },
        });
        return { ...h, rendered };
    };
    await test('analytics draws its heading, the nine stat cards, the sections of links rendered as markdown and the missing notes as searches', async () => {
        const entry = (file: string, inlinks: number, internalOutlinks: number, outlinks: number) => ({
            file,
            link: file,
            inlinks,
            internalOutlinks,
            outlinks,
        });
        const stats = {
            totalPages: 8,
            islands: [entry('Lone', 0, 0, 0)],
            wellConnected: [entry('Bridge', 3, 4, 4)],
            substantialNotes: 3,
            totalInternalLinks: 16,
            totalUnresolvedLinks: 3,
            recentlyActive: 1,
            staleNotes: 5,
            taggedNotes: 6,
            totalTags: 9,
            notesWithContent: [1, 2, 3, 4, 5, 6, 7],
            developedNotes: 5,
            shortNotes: 2,
            totalSize: 12345,
            avgSize: 1543.125,
            authorities: [entry('A', 9, 0, 0), entry('B', 5, 0, 0), entry('C', 4, 0, 0), entry('D', 3, 0, 0)],
            hubs: [],
            deadEnds: [entry('End', 2, 0, 0)],
            orphans: [entry('Stray', 0, 6, 6)],
            topMissingLinks: [
                { name: 'Gap (draft)', count: 4 },
                { name: 'Hole', count: 1 },
            ],
        };
        const h = analyticsHarness(stats),
            { el } = h.mount(
                '<analytics searchFolder="Topics"/><analytics showTitle={false} showInlineList={false} colors="accent"/>',
                'Notes/Stats.md',
            );
        await settle();
        const grid = (tint: (color: string) => string) =>
            '<div class="vault-analytics-grid">' +
            card(tint('var(--color-accent)'), 'CONNECTION HEALTH', '88%', 'connected', '1 islands, 1 bridges') +
            card(tint('var(--color-green)'), 'KNOWLEDGE DEPTH', '38%', 'substantial', '3 notes >1k chars') +
            card(tint('var(--color-purple)'), 'INTERNAL LINKS', '2.0', 'per note', '16 note-to-note') +
            card(tint('var(--color-blue)'), 'UNRESOLVED LINKS', '3', 'unresolved', '0.4 per note') +
            card(tint('var(--color-orange)'), 'FRESHNESS', '13%', 'active', '1 updated this week') +
            card(tint('var(--color-red)'), 'MAINTENANCE', '63%', 'stale', '5 notes >90 days old') +
            card(tint('var(--color-yellow)'), 'ORGANIZATION', '75%', 'tagged', '9 tags total') +
            card(tint('var(--color-cyan)'), 'CONTENT QUALITY', '71%', 'developed', '2 stub notes <200 chars') +
            card(tint('var(--color-pink)'), 'KNOWLEDGE SIZE', '8', 'notes', '12k chars, 1543 avg') +
            '</div>';
        const section = (title: string) => `<p><strong>${title}: </strong><span class="md"></span></p>`;
        assert.equal(
            el.innerHTML,
            '<h2>Analytics: Topics</h2>' +
                grid(color => color) +
                ['Authorities', 'Bridges', 'Islands', 'Dead-ends', 'Orphans'].map(section).join('') +
                '<p><strong>Missing Notes: </strong><a href="search:/\\[\\[Gap \\(draft\\)\\]\\]/">Gap (draft)</a> (4) • <a href="search:/\\[\\[Hole\\]\\]/">Hole</a> (1)</p>' +
                grid(() => 'var(--color-accent)'),
        );
        assert.deepEqual(h.rendered, [
            { text: '[[A]] (9) • [[B]] (5) • [[C]] (4)', source: 'Notes/Stats.md' },
            { text: '[[Bridge]] (3↔4)', source: 'Notes/Stats.md' },
            { text: '[[Lone]]', source: 'Notes/Stats.md' },
            { text: '[[End]] (2→)', source: 'Notes/Stats.md' },
            { text: '[[Stray]] (→6)', source: 'Notes/Stats.md' },
        ]);
        h.dispose();
    });
    await test('analytics over no notes shows 0% and 0.0, and the vault title without a folder', async () => {
        const h = analyticsHarness({
            totalPages: 0,
            islands: [],
            wellConnected: [],
            substantialNotes: 0,
            totalInternalLinks: 0,
            totalUnresolvedLinks: 0,
            recentlyActive: 0,
            staleNotes: 0,
            taggedNotes: 0,
            totalTags: 0,
            notesWithContent: [],
            developedNotes: 0,
            shortNotes: 0,
            totalSize: 0,
            avgSize: 0,
            authorities: [],
            hubs: [],
            deadEnds: [],
            orphans: [],
            topMissingLinks: [],
        });
        const { el } = h.mount('<analytics/>');
        await settle();
        const values = [...el.innerHTML.matchAll(/c-card-value">([^<]*)</g)].map(match => match[1]);
        assert.deepEqual(values, ['0%', '0%', '0.0', '0', '0%', '0%', '0%', '0%', '0']);
        assert(el.innerHTML.startsWith('<h2>Vault Analytics</h2>'));
        assert(el.innerHTML.includes('0.0 per note'));
        assert(!el.innerHTML.includes('NaN'));
        assert(!el.innerHTML.includes('<p>'));
        h.dispose();
    });
    await test('member, the ascending sort, grouping with aggregates and the other record functions', () => {
        const rows = [
            { name: 'b', place: { region: 'North' }, score: 4 },
            { name: 'a', place: { region: 'South' }, score: 9 },
            { name: 'c', place: { region: 'North' }, score: '7' },
            { name: 'd', place: { region: 'North' }, score: 1 },
            { name: 'e', place: {}, score: 3 },
            { name: 'f', place: { region: 'North' }, score: 6 },
        ];
        assert.equal(call(values.member, rows[0], 'place.region'), 'North');
        assert.equal(call(values.member, rows[4], 'place.region.deep'), undefined);
        assert.deepEqual(
            call(values.sortAscending, rows, 'place.region', 'name').map((row: any) => row.name),
            ['e', 'b', 'c', 'd', 'f', 'a'],
        );
        assert.deepEqual(
            call(values.sortAscending, [{ n: 10 }, { n: 9 }, { n: 'x' }], 'n').map((row: any) => row.n),
            call(values.sortDescending, [{ n: 10 }, { n: 9 }, { n: 'x' }], 'n')
                .map((row: any) => row.n)
                .reverse(),
        );
        const groups = call(values.group, rows, 'place.region', 'score') as any[];
        assert.deepEqual(
            groups.map(({ items, ...rest }) => ({ ...rest, names: items.map((row: any) => row.name) })),
            records(
                ['key', 'count', 'sum', 'mean', 'median', 'high', 'low', 'names'],
                [
                    ['North', 3, 11, 11 / 3, 4, 6, 1, ['b', 'c', 'd', 'f']],
                    ['South', 1, 9, 9, 9, 9, 9, ['a']],
                ],
            ),
        );
        assert.deepEqual(
            (call(values.group, [{ k: 'x', v: 2 }, { k: 'x', v: 5 }, { k: 'y' }], 'k', 'v') as any[]).map(
                ({ key, median, mean, count }) => [key, median, mean, count],
            ),
            [
                ['x', 3.5, 3.5, 2],
                ['y', null, null, 0],
            ],
        );
        assert.deepEqual(
            call(values.select, [{ place: { land: 'NO' }, land: 'SE' }, { land: 'DK' }, {}], {
                land: ['place.land', 'land'],
                score: 'score',
            }),
            [
                { land: 'NO', score: null },
                { land: 'DK', score: null },
                { land: null, score: null },
            ],
        );
        assert.deepEqual(
            ['x', 2, true, [1], { a: 1 }, null].map(value => call(values.typeOf, value)),
            ['string', 'number', 'boolean', 'list', 'record', null],
        );
        assert.deepEqual(
            call(
                values.excluding,
                [{ tags: ['trip/home'] }, { tags: 'trip' }, { tags: ['Trip/home'] }, {}],
                'tags',
                'trip/home',
            ),
            [{ tags: 'trip' }, { tags: ['Trip/home'] }, {}],
        );
        assert.deepEqual(call(values.templated, [{ link: 'A', n: { m: 2 } }], '[[{link}]] ({n.m}) {gone}'), [
            '[[A]] (2) ',
        ]);
        assert.equal(call(values.escapeRegExp, 'a.b[c](d)'), 'a\\.b\\[c\\]\\(d\\)');
        assert.equal(call(values.uppercase, 'se'), 'SE');
    });
    const placesHarness = () => {
        const h = harness(),
            queries: string[] = [];
        const rows = new Cell<unknown>([
            {
                path: 'Trips/Oslo.md',
                place: { country: 'no', state: 'Viken', locality: 'Oslo' },
                score: 8,
                tags: ['trip'],
            },
            {
                path: 'Trips/Bergen.md',
                place: { country: 'no', state: 'Vestland', locality: 'Bergen' },
                score: 6,
                tags: ['trip', 'trip/skip'],
            },
            {
                path: 'Trips/Sub/Drammen.md',
                place: { country: 'no', state: 'Viken', locality: 'Drammen' },
                score: 5,
                tags: [],
            },
            {
                path: 'Trips/Lund.md',
                place: { country: 'Sweden', state: 'Skane', locality: 'Lund' },
                score: '9',
                tags: [],
            },
            { path: 'Trips/Draft.md', tags: [] },
        ]);
        h.registry.resources.set('obsidian/entry', {
            key: input => input.path,
            open: (input: { path: string }, sink) =>
                sink.ready(input.path === 'Trips' ? { kind: 'folder', path: 'Trips', files: [] } : null),
        });
        h.registry.resources.set('obsidian/rows', {
            key: input => input.query,
            open: (input: { query: string }, sink, lifetime) => {
                queries.push(input.query);
                rows.read.open(undefined, sink, lifetime);
            },
        });
        return { ...h, rows, queries };
    };
    const flag = (code: string) =>
        `<img class="places-flag" src="https://flagsapi.com/${code.toUpperCase()}/flat/24.png" alt="${code}" style="contain: size; contain-intrinsic-size: 24px 24px; aspect-ratio: 1"></img>`;
    const country = (name: string, flagged = name.length === 2) =>
        `<li class="places-item">${flagged ? flag(name) : ''}<span class="places-name">${name}</span></li>`;
    const wrapper = (countries: string[], states: string[], towns: number, table = '', flags = true) =>
        '<div class="places-wrapper"><div class="places-section">' +
        `<div class="places-stat">${countries.length} countries visited</div><ul class="places-list places-countries">${countries.map(name => country(name, flags && name.length === 2)).join('')}</ul></div>` +
        `<div class="places-section"><div class="places-stat">${states.length} states visited</div>${states.length ? `<p class="places-inline-list">${states.join(', ')}</p>` : ''}</div>` +
        `<div class="places-section"><div class="places-stat">${towns} towns visited</div></div>${table}</div>`;
    await test('places over a folder reads its notes recursively as a query, leaves out the excluded tag by substring and keeps its lists, flags sized ahead', async () => {
        const h = placesHarness(),
            { el } = h.mount('<places source=" Trips " excludeTag="skip" showStateTable={true}/>');
        await settle();
        assert.deepEqual(h.queries, ['file.inFolder("Trips")']);
        const row = (cells: (string | number)[]) =>
            `<tr>${cells
                .slice(0, 5)
                .map(cell => `<td>${cell}</td>`)
                .join('')}<td class="places-count"><span>${cells[5]}</span></td></tr>`;
        assert.equal(
            el.innerHTML,
            wrapper(
                ['no', 'Sweden'],
                ['Skane', 'Viken'],
                3,
                '<div class="places-section places-table-section"><table class="places-table"><thead><tr><th>State</th><th>Median</th><th>Average</th><th>High</th><th>Low</th><th>Count</th></tr></thead>' +
                    `<tbody>${row(['Viken', 6.5, '6.50', 8, 5, 2])}</tbody></table></div>`,
            ),
        );
        h.rows.set([
            ...(h.rows.value as unknown[]),
            {
                path: 'Trips/Kiruna.md',
                place: { country: 'se', state: 'Norrbotten', locality: 'Kiruna' },
                score: 10,
                tags: [],
            },
        ]);
        await settle();
        assert(el.innerHTML.includes(country('se')));
        assert(
            el.innerHTML.includes(row(['Norrbotten', 10, '10.00', 10, 10, 1]) + row(['Viken', 6.5, '6.50', 8, 5, 2])),
        );
        h.dispose();
    });
    await test('places over a query reads it as written and shows no table by default; over a list of records it reads the field paths, then the plain members', async () => {
        const h = placesHarness();
        h.registry.resources.set(
            'vault/visited',
            new Cell([
                { place: { country: 'fi', state: 'Uusimaa' }, score: 7 },
                { country: 'dk', locality: 'Aarhus' },
                { country: '' },
            ]).read,
        );
        const { el } = h.mount(
            '<Read name="visited" from="visited"/><places source="file.hasTag(&quot;trip&quot;)" showFlags={false}/>' +
                '<places source={visited} showStateTable={true}/><places source=""/>',
        );
        await settle();
        assert.deepEqual(h.queries, ['file.hasTag("trip")']);
        assert.equal(
            el.innerHTML,
            wrapper(['no', 'Sweden'], ['Skane', 'Vestland', 'Viken'], 4, '', false) +
                wrapper(
                    ['dk', 'fi'],
                    ['Uusimaa'],
                    1,
                    '<div class="places-section places-table-section"><table class="places-table"><thead><tr><th>State</th><th>Median</th><th>Average</th><th>High</th><th>Low</th><th>Count</th></tr></thead>' +
                        '<tbody><tr><td>Uusimaa</td><td>7</td><td>7.00</td><td>7</td><td>7</td><td class="places-count"><span>1</span></td></tr></tbody></table></div>',
                ) +
                wrapper([], [], 0),
        );
        h.dispose();
    });
}
