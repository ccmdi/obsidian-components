import { test } from 'node:test';
import { strict as assert } from 'assert';
import { baseQueries, vaultStorage } from './fixtures';
import { compile } from '../src/markup/authoring/compile';
import { Cell, Handle, same } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore, Sink } from '../src/markup/kernel/resources';
import { Registry } from '../src/markup/view/registry';
import { installPackage } from '../src/markup/package';
import { tasks, tickTask } from '../src/markup/standard/tasks';
import { noteTime, reminders } from '../src/markup/standard/reminders';
import { deviceLocation } from '../src/markup/adapters/obsidian/device';
import { taskNotes, tick as tickCommand } from '../src/markup/adapters/obsidian/notes';
import { disposeAllFeeds } from '../src/markup/adapters/obsidian/bases';
import { Plain } from '../src/markup/kernel/resources';
import { positional } from '../src/markup/pure';
import { TFile } from './mocks/obsidian';
import { builtins } from './builtins';
import { blockElement } from './dom';
import { mountBlock } from './mount';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const settle = async () => {
    for (let i = 0; i < 12; i++) await wait(0);
};

interface Note {
    body: string;
    mtime?: number;
    props?: Record<string, unknown>;
}
interface World {
    notes: Record<string, Note>;
    queries: Record<string, string[]>;
}

/**
 * A garden of notes held in a cell, with every Obsidian capability reminders use answered from it: tasks of a note and of a query
 * as the adapter answers them, the device Location over local storage, the tick command writing the note's body, and recorded navigation.
 */
export function garden(initial: World, host = 'Home.md') {
    const owner = new Lifetime(),
        store = new ResourceStore(),
        registry = new Registry(),
        { doc } = blockElement(),
        storage = vaultStorage();
    builtins(registry);
    const world = new Cell<World>(initial),
        opened: Record<string, unknown>[] = [],
        created: Record<string, unknown>[] = [],
        clock = new Cell(Date.UTC(2031, 4, 20, 12));
    const properties = new Map<string, Cell<unknown>>(),
        frontmatter: Record<string, Record<string, unknown>> = {};
    let failing = false,
        gate: Promise<void> | null = null;
    const follow = (answer: (value: World) => unknown, sink: { ready(value: unknown): void }, lifetime: Lifetime) =>
        world.read.open(
            undefined,
            { ready: value => sink.ready(answer(value)), pending: () => {}, fail: () => {} },
            lifetime,
        );
    const name = (path: string) => path.split('/').pop()!.replace(/\.md$/, '');
    const row = (path: string, section: string) => {
        const note = world.value.notes[path];
        return { path, name: name(path), mtime: note.mtime ?? 0, ...note.props, tasks: tasks(note.body, section) };
    };
    const files = new Map<string, TFile>();
    const file = (path: string) => {
        if (!files.has(path)) files.set(path, Object.assign(new TFile(), { path, basename: name(path) }));
        return files.get(path)!;
    };
    const app: any = {
        ...storage.app,
        vault: {
            getAbstractFileByPath: (path: string) => (world.value.notes[path] ? file(path) : null),
            process: async (target: TFile, edit: (text: string) => string) => {
                await wait(1);
                if (gate) await gate;
                if (failing) throw new Error('disk is full');
                const before = world.value.notes[target.path].body,
                    next = edit(before);
                if (next !== before)
                    world.set({
                        ...world.value,
                        notes: {
                            ...world.value.notes,
                            [target.path]: { ...world.value.notes[target.path], body: next },
                        },
                    });
                return next;
            },
        },
    };
    const taskRead: Resource<any, unknown> = {
        key: input => JSON.stringify(input),
        equal: same,
        open: (input, sink, lifetime) =>
            follow(
                value =>
                    'path' in input
                        ? tasks(value.notes[input.path].body, input.section ?? '')
                        : (value.queries[input.query] ?? [])
                              .map(path => row(path, input.section ?? ''))
                              .sort((a, b) => noteTime(b.name, b.mtime) - noteTime(a.name, a.mtime))
                              .slice(0, input.newest),
                sink,
                lifetime,
            ),
    };
    const entry: Resource<{ path: string }, unknown> = {
        key: input => input.path,
        equal: same,
        open: (input, sink, lifetime) =>
            follow(value => (value.notes[input.path] ? { kind: 'file', path: input.path } : null), sink, lifetime),
    };
    const propertyLocation: Resource<{ path: string; property: string }, Handle> = {
        key: input => JSON.stringify([input.path, input.property]),
        equal: same,
        open: (input, sink, lifetime) => {
            const key = `${input.path}#${input.property}`;
            if (!properties.has(key))
                properties.set(key, new Cell<unknown>(frontmatter[input.path]?.[input.property] ?? null));
            const cell = properties.get(key)!;
            cell.read.open(
                undefined,
                Sink.contramap(sink, () => cell.handle()),
                lifetime,
            );
        },
    };
    installPackage(
        registry,
        {
            namespace: 'obsidian',
            sources: [],
            resources: { taskNotes: taskRead, entry, device: deviceLocation(app), clock: clock.read, propertyLocation },
            commands: {
                tick: tickCommand(app),
                open: args => {
                    opened.push(args);
                },
                openOrCreate: args => {
                    created.push(args);
                },
                openLink: () => {},
            },
            elements: {
                icon: {
                    args: { name: { type: 'string', required: true, params: {} } },
                    make: props => {
                        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
                        svg.setAttribute('class', `lucide-${props.name}`);
                        return { node: svg as unknown as Node };
                    },
                },
            },
        },
        () => () => {},
    );
    const mount = (markup: string) => {
        const { el } = mountBlock(
            { registry, store, owner, properties: { key: () => '', open: (_input, sink) => sink.ready(null) } },
            { path: 'Test.md', text: markup },
            host,
        );
        return el;
    };
    return {
        owner,
        store,
        registry,
        world,
        clock,
        opened,
        created,
        storage,
        properties,
        frontmatter,
        mount,
        fail: (on: boolean) => {
            failing = on;
        },
        hold: () => {
            let release!: () => void;
            gate = new Promise(resolve => (release = resolve));
            return () => {
                gate = null;
                release();
            };
        },
        body: (path: string, body: string) =>
            world.set({
                ...world.value,
                notes: { ...world.value.notes, [path]: { ...world.value.notes[path], body } },
            }),
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}
export type Garden = ReturnType<typeof garden>;

const chevron = '<span class="c-toggle"><svg class="lucide-chevron-down"></svg></span>';
const box = (state = '') => `<input class="reminder-checkbox task-list-item-checkbox" type="checkbox"${state}></input>`;
const item = (text: string, classes = '', style = '', state = '', age = '') =>
    `<div class="reminder-item${classes}"${style ? ` style="${style}"` : ''}>${box(state)}<span class="reminder-text">${text}</span>${age}</div>`;
const header = (title: string, count?: number) =>
    `<div class="reminders-header"><h3 class="reminders-title">${title}</h3>${count === undefined ? '' : `<span class="c-pill accent reminders-count">${count}</span>`}</div>`;
const pill = (text: string | number, classes = '') => `<span class="c-pill${classes}">${text}</span>`;
const byClass = (root: { elements(): any[] }, name: string) =>
    root.elements().filter(node => (node.getAttribute('class') ?? '').split(' ').includes(name));
const boxes = (root: { elements(): any[] }) => root.elements().filter(node => node.localName === 'input');
/** A click bubbling from an element through its ancestors until a handler stops it, as a browser dispatches one. */
function bubble(target: any, name: string): void {
    let stopped = false;
    const event = {
        target,
        stopPropagation: () => {
            stopped = true;
        },
        preventDefault() {},
    };
    for (let at = target; at && !stopped; at = at.parentNode)
        for (const listener of at.listeners?.get(name) ?? []) listener(event);
}
const tick = (input: any, checked = true) => input.dispatch('click', { target: { checked, value: 'on' } });

/** A garden with daily beds, plots as projects, and a goals note, read by a tiered block over all four kinds of tier. */
function plots() {
    return garden({
        notes: {
            'Beds/2031-05-18.md': { body: '# Tasks\n- [ ] Water ferns\n- [ ] Old chore' },
            'Beds/2031-05-19.md': {
                body: '# Tasks\n- [ ] Water ferns\n- [x] Sow peas\n\t- [ ] Weed **beds**\n- [ ] Water ferns\n# Journal\n- [ ] Not a task here',
            },
            'Plots/Fern.md': {
                body: '- [ ] Mulch\n- [ ] Prune [[Fern]]',
                mtime: 5,
                props: { priority: 2, progress: 40 },
            },
            'Plots/Moss.md': { body: 'Nothing to do.', mtime: 9, props: { priority: 4, progress: 70 } },
            'Plots/Oak.md': { body: '- [ ] Stake', mtime: 7, props: { priority: 4 } },
            'Goals.md': {
                body: '- [ ] Loose\n## Spring\n- [ ] Plant bulbs\n## Autumn\n- [ ] Rake\n## Spring\n- [ ] Split hostas',
            },
            'Plots.md': { body: '' },
        },
        queries: {
            daily: ['Beds/2031-05-18.md', 'Beds/2031-05-19.md'],
            plots: ['Plots/Fern.md', 'Plots/Moss.md', 'Plots/Oak.md'],
            goals: ['Goals.md'],
        },
    });
}
const tiered = (
    tiers = `
 record("label", "Today", "open", "tasks", "section", "# Tasks", "note", "Beds/" + isoDate(today), "template", "Templates/Bed.md", "tasks", openTasks(tier0)),
 record("label", "Plots", "open", "groups", "note", "Plots.md", "badge", "priority", "badgeScale", 5, "progress", "progress", "groups", noteGroups(tier1, "priority")),
 record("label", "Goals", "open", "none", "note", "Goals.md", "groups", headingGroups(tier2))`,
) => `<Read name="today" from="obsidian/clock" interval={86400000}/>
<Read name="tier0" from="obsidian/taskNotes" query="daily" section="# Tasks" newest={1}/>
<Read name="tier1" from="obsidian/taskNotes" query="plots"/>
<Read name="tier2" from="obsidian/taskNotes" query="goals"/>
<reminders title="Chores" groups={array(${tiers})}/>`;

async function main() {
    await test('a tiered block draws its DOM: the header total, a latest tier, notes as groups sorted by a property with empty notes kept, and headings as groups', async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const heat = (value: number) =>
            `background: color-mix(in srgb, hsl(${Math.round(210 - 210 * value)} 70% 52% / 0.55) 70%, hsla(var(--color-accent-hsl), 0.55))`;
        const group = (name: string, path: string, count: number, decoration: string, body: string, collapsed = true) =>
            `<div class="c-collapsible rem-sub${count ? '' : ' is-empty'}${collapsed || !count ? ' collapsed' : ''}"><div class="c-collapsible-header rem-sub-header">${chevron}<span class="rem-sub-label rem-tier-link">${name}</span>${decoration}${pill(count, ' rem-count')}</div>` +
            `<div class="c-collapsible-body rem-sub-body reminders-list">${body}</div></div>`;
        const meter = (percent: number) =>
            `<div class="c-meter" title="${percent}%" style="--progress: ${percent}%"></div>`;
        const tier = (label: string, count: number, classes: string, body: string, link = ' rem-tier-link') =>
            `<div class="c-collapsible rem-tier${classes}"><div class="c-collapsible-header rem-tier-header">${chevron}<span class="rem-tier-label${link}">${label}</span>${pill(count, ' rem-count')}</div><div class="c-collapsible-body rem-tier-body">${body}</div></div>`;
        assert.equal(
            el.innerHTML,
            '<div class="reminders-container reminders-tiered">' +
                header('Chores', 10) +
                tier(
                    'Today',
                    3,
                    '',
                    '<div class="reminders-list">' +
                        item('Water ferns') +
                        item('Weed <strong>beds</strong>', '', 'margin-left: 1.2em') +
                        item('Water ferns') +
                        '</div>',
                ) +
                tier(
                    'Plots',
                    3,
                    '',
                    group(
                        'Moss',
                        'Plots/Moss.md',
                        0,
                        `<span class="c-pill" style="${heat(0.8)}">4</span>${meter(70)}`,
                        '',
                    ) +
                        group(
                            'Oak',
                            'Plots/Oak.md',
                            1,
                            `<span class="c-pill" style="${heat(0.8)}">4</span>`,
                            item('Stake'),
                        ) +
                        group(
                            'Fern',
                            'Plots/Fern.md',
                            2,
                            `<span class="c-pill" style="${heat(0.4)}">2</span>${meter(40)}`,
                            item('Mulch') + item('Prune <a class="internal-link" href="Fern">Fern</a>'),
                        ),
                ) +
                tier(
                    'Goals',
                    4,
                    ' collapsed',
                    group('Other', 'Goals.md', 1, '', item('Loose')) +
                        group('Spring', 'Goals.md', 2, '', item('Plant bulbs') + item('Split hostas')) +
                        group('Autumn', 'Goals.md', 1, '', item('Rake')),
                ) +
                '</div>',
        );
        g.dispose();
    });

    await test('a tier without tasks is clear, not expandable and holds the never-visible Clear; a tier label without a note is no link; limit caps a tier and each group', async () => {
        const g = plots(),
            el = g.mount(
                tiered(`
 record("label", "Quiet", "tasks", openTasks(tier1, 0)),
 record("label", "Capped", "tasks", openTasks(tier1, 2)),
 record("label", "Few", "groups", noteGroups(tier1, null, 1)),
 record("label", "Empty", "groups", headingGroups(array()))`),
            );
        await settle();
        const tiers = byClass(el, 'rem-tier');
        assert.deepEqual(
            tiers.map(node => node.getAttribute('class')),
            [
                'c-collapsible rem-tier',
                'c-collapsible rem-tier',
                'c-collapsible rem-tier',
                'c-collapsible rem-tier clear is-empty collapsed',
            ],
        );
        assert.deepEqual(byClass(tiers[0], 'reminder-text').length, 3);
        assert.deepEqual(
            byClass(tiers[1], 'reminder-text').map(node => node.innerHTML),
            ['Stake', 'Mulch'],
        );
        assert.deepEqual(
            byClass(tiers[2], 'rem-sub-label').map(node => node.innerHTML),
            ['Fern', 'Moss', 'Oak'],
        );
        assert.deepEqual(
            byClass(tiers[2], 'rem-count').map(node => node.innerHTML),
            ['2', '1', '0', '1'],
        );
        assert.equal(
            byClass(tiers[3], 'c-collapsible-body')[0].innerHTML,
            '<div class="reminders-empty rem-clear">Clear.</div>',
        );
        assert.equal(byClass(tiers[3], 'rem-tier-label')[0].getAttribute('class'), 'rem-tier-label');
        assert.equal(byClass(el, 'reminders-count')[0].innerHTML, '7');
        g.dispose();
    });

    await test('tier labels open their note, a missing one is created from its template with today in its path, and a group label opens its note', async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const labels = byClass(el, 'rem-tier-link');
        labels[0].dispatch('click');
        await settle();
        assert.deepEqual(g.created.pop(), { folder: 'Beds', name: '2031-05-20', template: 'Templates/Bed.md' });
        labels[1].dispatch('click');
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Plots.md' });
        g.body('Beds/2031-05-20.md', '');
        g.world.set({ ...g.world.value, notes: { ...g.world.value.notes, 'Beds/2031-05-20.md': { body: '' } } });
        await settle();
        byClass(el, 'rem-tier-link')[0].dispatch('click');
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Beds/2031-05-20.md' });
        assert.equal(g.created.length, 0);
        const moss = byClass(el, 'rem-sub-label')[0];
        moss.dispatch('click', { ctrlKey: true });
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Plots/Moss.md', newTab: true });
        moss.dispatch('auxclick', { button: 1 });
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Plots/Moss.md', newTab: true });
        byClass(el, 'reminder-item')[0].dispatch('click', { ctrlKey: false, metaKey: false });
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Beds/2031-05-19.md', newTab: false });
        g.dispose();
    });

    await test("what is expanded defaults from each tier's open, is written at a path into the record kept on this device, and a new block starts from it", async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const key = 'components-reminders:Home.md';
        assert.deepEqual(JSON.parse(g.storage.stored.get(key)!), {});
        const headerOf = (label: string) =>
            byClass(el, 'c-collapsible-header').find(node => node.innerHTML.includes(`>${label}<`))!;
        const state = (label: string) => headerOf(label).parentNode.getAttribute('class');
        assert.equal(state('Today'), 'c-collapsible rem-tier');
        assert.equal(state('Goals'), 'c-collapsible rem-tier collapsed');
        assert.equal(state('Fern'), 'c-collapsible rem-sub collapsed');
        headerOf('Today').dispatch('click');
        headerOf('Goals').dispatch('click');
        headerOf('Fern').dispatch('click');
        await settle();
        assert.deepEqual(JSON.parse(g.storage.stored.get(key)!), {
            't:Today': false,
            't:Goals': true,
            's:Plots/Fern': true,
        });
        assert.equal(state('Today'), 'c-collapsible rem-tier collapsed');
        assert.equal(state('Goals'), 'c-collapsible rem-tier');
        assert.equal(state('Fern'), 'c-collapsible rem-sub');
        headerOf('Moss').dispatch('click');
        await settle();
        assert.equal(JSON.parse(g.storage.stored.get(key)!)['s:Plots/Moss'], undefined);
        byClass(el, 'rem-tier-link')
            .find(node => node.innerHTML === 'Plots')!
            .dispatch('click');
        await settle();
        assert.equal(state('Plots'), 'c-collapsible rem-tier');
        g.dispose();
        const again = garden(g.world.value);
        again.storage.app.saveLocalStorage(key, { 't:Today': false, 's:Plots/Fern': true });
        const next = again.mount(tiered());
        await settle();
        assert.deepEqual(
            byClass(next, 'rem-tier').map(node => node.getAttribute('class')),
            ['c-collapsible rem-tier collapsed', 'c-collapsible rem-tier', 'c-collapsible rem-tier collapsed'],
        );
        assert.equal(
            byClass(next, 'rem-sub')
                .map(node => node.getAttribute('class'))
                .filter(name => !name.includes('collapsed')).length,
            1,
        );
        again.dispose();
    });

    await test('ticking a task: the box holds ticked and disabled while it completes, the tick lands in its section, then the item takes completed, the counts follow, and it leaves 300 ms later', async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const items = byClass(el, 'reminder-item'),
            [first, , third] = items,
            release = g.hold();
        tick(boxes(first)[0]);
        await settle();
        assert.equal(first.getAttribute('class'), 'reminder-item completing');
        assert.equal(boxes(first)[0].innerHTML, '');
        assert.deepEqual([boxes(first)[0].getAttribute('checked'), boxes(first)[0].getAttribute('disabled')], ['', '']);
        release();
        while (!first.getAttribute('class').includes('completed')) await wait(0);
        const left = Date.now();
        assert.equal(
            g.world.value.notes['Beds/2031-05-19.md'].body,
            '# Tasks\n- [x] Water ferns\n- [x] Sow peas\n\t- [ ] Weed **beds**\n- [ ] Water ferns\n# Journal\n- [ ] Not a task here',
        );
        const after = byClass(el, 'reminder-item');
        assert(
            after.includes(first) && after.includes(third),
            'the leaving item stays and the others keep their nodes',
        );
        assert.equal(first.getAttribute('class'), 'reminder-item completing completed');
        assert.equal(third.getAttribute('class'), 'reminder-item');
        assert.equal(byClass(el, 'reminders-count')[0].innerHTML, '9');
        assert.equal(byClass(el, 'rem-count')[0].innerHTML, '2');
        await wait(200 - (Date.now() - left));
        assert(byClass(el, 'reminder-item').includes(first));
        await wait(400 - (Date.now() - left));
        assert(!byClass(el, 'reminder-item').includes(first));
        assert(byClass(el, 'reminder-item').includes(third));
        g.dispose();
    });

    await test('ticking in a group tier and a heading tier writes that note, and two equal texts in two sections tick apart', async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const goals = byClass(el, 'reminder-item').find(node => node.innerHTML.includes('Split hostas'))!;
        tick(boxes(goals)[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(
            g.world.value.notes['Goals.md'].body,
            '- [ ] Loose\n## Spring\n- [ ] Plant bulbs\n## Autumn\n- [ ] Rake\n## Spring\n- [x] Split hostas',
        );
        assert.equal(byClass(el, 'reminders-count')[0].innerHTML, '9');
        const stake = byClass(el, 'reminder-item').find(node => node.innerHTML.includes('Stake'))!;
        tick(boxes(stake)[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(g.world.value.notes['Plots/Oak.md'].body, '- [x] Stake');
        const oak = byClass(el, 'rem-sub').find(node => node.innerHTML.includes('>Oak<'))!;
        assert.equal(byClass(oak, 'rem-count')[0].innerHTML, '0');
        g.dispose();
        const twins = garden({
            notes: { 'Beds/2031-05-19.md': { body: '# Tasks\n- [ ] Water\n# Later\n- [ ] Water' } },
            queries: { daily: ['Beds/2031-05-19.md'] },
        });
        const both =
            twins.mount(`<Read name="tier0" from="obsidian/taskNotes" query="daily" section="# Tasks"/><Read name="tier1" from="obsidian/taskNotes" query="daily" section="# Later"/>
<reminders groups={array(record("label", "Now", "section", "# Tasks", "tasks", openTasks(tier0)), record("label", "Later", "section", "# Later", "tasks", openTasks(tier1)))}/>`);
        await settle();
        tick(boxes(byClass(both, 'rem-tier')[1])[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(twins.world.value.notes['Beds/2031-05-19.md'].body, '# Tasks\n- [ ] Water\n# Later\n- [x] Water');
        tick(boxes(byClass(both, 'rem-tier')[0])[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(twins.world.value.notes['Beds/2031-05-19.md'].body, '# Tasks\n- [x] Water\n# Later\n- [x] Water');
        twins.dispose();
    });

    await test('a tick that finds no open task reverts the item; of two equal texts the first ticks and the one ticked leaves', async () => {
        const g = plots(),
            el = g.mount(tiered());
        await settle();
        const [first, , third] = byClass(el, 'reminder-item');
        g.world.value.notes['Beds/2031-05-19.md'].body = '# Tasks\n- [x] Sow peas';
        tick(boxes(first)[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(first.getAttribute('class'), 'reminder-item');
        assert.deepEqual(
            [boxes(first)[0].getAttribute('checked'), boxes(first)[0].getAttribute('disabled')],
            [null, null],
        );
        g.body('Beds/2031-05-19.md', '# Tasks\n- [ ] Water ferns\n- [ ] Weed\n- [ ] Water ferns');
        await settle();
        const [top, , bottom] = byClass(el, 'reminder-item').filter(
            node => !node.getAttribute('class').includes('completed'),
        );
        tick(boxes(bottom)[0]);
        await settle();
        await wait(5);
        await settle();
        assert.equal(
            g.world.value.notes['Beds/2031-05-19.md'].body,
            '# Tasks\n- [x] Water ferns\n- [ ] Weed\n- [ ] Water ferns',
        );
        assert.equal(top.getAttribute('class'), 'reminder-item completed');
        assert.equal(bottom.getAttribute('class'), 'reminder-item');
        assert.equal(third, bottom);
        g.dispose();
    });

    await test('stored rows draw groups: done of total, accent when all are done, done items kept; ticks and unticks write that task at its path, and collapse writes the row', async () => {
        const g = garden({ notes: {}, queries: {} }, 'Days/2031-05-19.md');
        g.frontmatter['Days/2031-05-19.md'] = {
            plots: [
                {
                    name: 'Fern bed',
                    path: 'Plots/Fern.md',
                    priority: 3,
                    progress: 50,
                    tasks: [
                        { text: 'Mulch', done: false, indent: 0 },
                        { text: 'Edge', done: true, indent: 1 },
                    ],
                },
                {
                    name: 'Moss bed',
                    path: 'Plots/Moss.md',
                    priority: 0,
                    collapsed: true,
                    tasks: [{ text: 'Rake', done: true }],
                },
                { name: 'Oak bed', path: 'Plots/Oak.md' },
            ],
        };
        const el = g.mount('<reminders property="plots" showHeader={false} badge="priority" progress="progress"/>');
        await settle();
        const group = (name: string, count: string, decoration: string, body: string, classes = '') =>
            `<div class="c-collapsible rem-sub${classes}"><div class="c-collapsible-header rem-sub-header">${chevron}<span class="rem-sub-label rem-tier-link">${name}</span>${decoration}${count}</div>` +
            `<div class="c-collapsible-body rem-sub-body reminders-list">${body}</div></div>`;
        assert.equal(
            el.innerHTML,
            '<div class="reminders-container">' +
                group(
                    'Fern bed',
                    pill('1/2', ' rem-count'),
                    '<span class="c-pill">3</span><div class="c-meter" title="50%" style="--progress: 50%"></div>',
                    item('Mulch') + item('Edge', ' done', 'margin-left: 1.2em', ' checked=""'),
                ) +
                group(
                    'Moss bed',
                    pill('1/1', ' accent rem-count'),
                    '',
                    item('Rake', ' done', '', ' checked=""'),
                    ' collapsed',
                ) +
                group('Oak bed', '', '', '', ' is-empty collapsed') +
                '</div>',
        );
        const [mulch, edge] = boxes(el);
        tick(mulch, true);
        tick(edge, false);
        await settle();
        const value = g.properties.get('Days/2031-05-19.md#plots')!.value as any[];
        assert.deepEqual(value[0].tasks, [
            { text: 'Mulch', done: true, indent: 0 },
            { text: 'Edge', done: false, indent: 1 },
        ]);
        assert.equal(value[1], (g.frontmatter['Days/2031-05-19.md'].plots as unknown[])[1]);
        assert.deepEqual(
            byClass(el, 'rem-count').map(node => [node.innerHTML, node.getAttribute('class')]),
            [
                ['1/2', 'c-pill rem-count'],
                ['1/1', 'c-pill accent rem-count'],
            ],
        );
        assert.deepEqual(
            byClass(el, 'reminder-item').map(node => node.getAttribute('class')),
            ['reminder-item done', 'reminder-item', 'reminder-item done'],
        );
        byClass(el, 'rem-sub-header')[0].dispatch('click');
        await settle();
        assert.equal((g.properties.get('Days/2031-05-19.md#plots')!.value as any[])[0].collapsed, true);
        assert.equal(byClass(el, 'rem-sub')[0].getAttribute('class'), 'c-collapsible rem-sub collapsed');
        byClass(el, 'rem-sub-label')[0].dispatch('click', { ctrlKey: false, metaKey: false });
        await settle();
        assert.deepEqual(g.opened.pop(), { path: 'Plots/Fern.md', newTab: false });
        g.dispose();
    });

    await test('rows without a Location to write tick nothing and fold on their own; no rows say Nothing here under the header and subtitle', async () => {
        const g = garden({ notes: {}, queries: {} });
        const el = g.mount(
            `<reminders data={array(record("name", "Fern bed", "path", "Plots/Fern.md", "tasks", array(record("text", "Mulch", "done", false))))}/>`,
        );
        await settle();
        tick(boxes(el)[0]);
        await settle();
        assert.equal(byClass(el, 'reminder-item')[0].getAttribute('class'), 'reminder-item');
        assert.equal(boxes(el)[0].getAttribute('checked'), null);
        byClass(el, 'rem-sub-header')[0].dispatch('click');
        await settle();
        assert.equal(byClass(el, 'rem-sub')[0].getAttribute('class'), 'c-collapsible rem-sub collapsed');
        const empty = g.mount('<reminders data={array()} title="Plots" subtitle="This week"/>');
        await settle();
        assert.equal(
            empty.innerHTML,
            '<div class="reminders-container">' +
                header('Plots') +
                '<div class="reminders-subtitle">This week</div><div class="reminders-empty">Nothing here.</div></div>',
        );
        g.dispose();
    });

    await test('the query mode lists each text once from the newest note holding it, unless ticked there, aged from the oldest, sorted and capped', async () => {
        const day = (date: string, body: string, mtime = 0, props = {}) =>
            [`Beds/${date}.md`, { body, mtime, props }] as const;
        const g = garden({
            notes: Object.fromEntries([
                day('2031-05-19', '- [ ] Water\n- [x] Sow\n# Elsewhere\n- [ ] Prune'),
                day('2031-05-01', '- [ ] Water\n- [ ] Sow\n- [ ] Weed'),
                day('2031-04-20', '- [ ] Weed\n- [ ] Edge'),
                day('2030-01-01', '- [ ] Ancient'),
            ]),
            queries: { beds: ['Beds/2031-04-20.md', 'Beds/2031-05-19.md', 'Beds/2031-05-01.md', 'Beds/2030-01-01.md'] },
        });
        const el = g.mount('<reminders query="beds" title="Beds" showAges={true} colorAges={true}/>');
        await settle();
        const age = (days: number, color: string) =>
            `<span class="reminder-age"><span style="color: ${color}; font-weight: bold">(${days} days old)</span></span>`;
        assert.equal(
            el.innerHTML,
            '<div class="reminders-container">' +
                header('Beds', 4) +
                '<div class="reminders-list">' +
                item('Weed', '', '', '', age(30, 'rgba(244, 67, 54, 0.9)')) +
                item('Edge', '', '', '', age(30, 'rgba(244, 67, 54, 0.9)')) +
                item('Water', '', '', '', age(19, 'rgba(244, 67, 54, 0.7)')) +
                item('Prune') +
                '</div></div>',
        );
        const sorted = (sort: string) => g.mount(`<reminders query="beds" sort="${sort}" limit={3}/>`);
        const texts = async (sort: string) => {
            const block = sorted(sort);
            await settle();
            return byClass(block, 'reminder-text').map(node => node.innerHTML);
        };
        assert.deepEqual(await texts('text'), ['Edge', 'Prune', 'Water']);
        assert.deepEqual(await texts('date'), ['Water', 'Prune', 'Weed']);
        const none = g.mount('<reminders query="nothing"/>'),
            blank = g.mount('<reminders/>');
        await settle();
        assert.equal(none.innerHTML, '<div class="reminders-container">No files found matching query.</div>');
        assert.equal(blank.innerHTML, '<div class="reminders-container">No files found matching query.</div>');
        g.body('Beds/2031-05-19.md', '- [x] Water\n- [x] Prune');
        g.body('Beds/2031-05-01.md', '');
        g.body('Beds/2031-04-20.md', '');
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="reminders-container">' +
                header('Beds') +
                '<div class="reminders-empty">No incomplete tasks found.</div></div>',
        );
        g.dispose();
    });

    await test('the one task reader reads a section; a tick takes the first open task of its text within the section only, keeping line endings, and none when there is none', () => {
        const text = '# Tasks\r\n- [ ] Water\r\n\t- [/] Weed\r\n- [ ] Water\r\n# Later\r\n- [ ] Water\r\n- [x] Sow';
        assert.deepEqual(
            tasks(text, '# Tasks').map(task => [task.text, task.done, task.indent]),
            [
                ['Water', false, 0],
                ['Weed', false, 1],
                ['Water', false, 0],
            ],
        );
        assert.equal(
            tickTask(text, '# Later', 'Water'),
            '# Tasks\r\n- [ ] Water\r\n\t- [/] Weed\r\n- [ ] Water\r\n# Later\r\n- [x] Water\r\n- [x] Sow',
        );
        assert.equal(
            tickTask(text, '# Tasks', 'Water'),
            '# Tasks\r\n- [x] Water\r\n\t- [/] Weed\r\n- [ ] Water\r\n# Later\r\n- [ ] Water\r\n- [x] Sow',
        );
        assert.equal(
            tickTask(text, '# Tasks', 'Weed'),
            '# Tasks\r\n- [ ] Water\r\n\t- [x] Weed\r\n- [ ] Water\r\n# Later\r\n- [ ] Water\r\n- [x] Sow',
        );
        assert.equal(tickTask(text, '# Later', 'Sow'), null);
        assert.equal(tickTask(text, '# Missing', 'Water'), null);
        assert.equal(tickTask(text, '', 'Water')?.split('\r\n')[1], '- [x] Water');
    });

    await test('the tick command reports a tick written as true, and false for a note gone or a task not open in its section; anything else is refused', async () => {
        const g = plots(),
            command = g.registry.commands.get('obsidian/tick')!;
        assert.equal(await command({ path: 'Plots/Oak.md', text: 'Stake' }, { event: {} }), true);
        assert.equal(g.world.value.notes['Plots/Oak.md'].body, '- [x] Stake');
        assert.equal(await command({ path: 'Plots/Oak.md', text: 'Stake' }, { event: {} }), false);
        assert.equal(await command({ path: 'Plots/Gone.md', text: 'Stake' }, { event: {} }), false);
        assert.equal(
            await command({ path: 'Beds/2031-05-19.md', section: '# Journal', text: 'Water ferns' }, { event: {} }),
            false,
        );
        await assert.rejects(async () => command({ path: 'Plots/Oak.md' }, { event: {} }), /requires a note path/);
        g.dispose();
    });

    await test('tasks for a query answer each matched note newest first as a row with its properties and its tasks in a section, again on a body change and on a membership change, kept as plain records', async () => {
        const global = globalThis as any,
            saved = { window: global.window, document: global.document };
        global.window = { setTimeout, clearTimeout };
        global.document = { body: { createDiv: () => ({ style: {}, remove() {} }) } };
        const note = (path: string, mtime: number) =>
            Object.assign(new TFile(), {
                path,
                basename: path.replace(/^.*\/|\.md$/g, ''),
                stat: { ctime: 0, mtime, size: 0 },
            });
        const base = Object.assign(new TFile(), { path: 'Garden.base', basename: 'Garden', extension: 'base' });
        const [older, newer, fern] = [
            note('Beds/2031-05-01.md', 50),
            note('Beds/2031-05-02.md', 10),
            note('Plots/Fern.md', 99),
        ];
        const bodies: Record<string, string> = {
            [older.path]: '# Tasks\n- [ ] Rake',
            [newer.path]: '# Tasks\n- [x] Sow\n# Notes\n- [ ] Not here',
            [fern.path]: '# Tasks\n- [ ] Mulch',
        };
        const matches: Record<string, TFile[]> = { 'file.inFolder("Beds")': [older, newer] };
        const { app, changed, controllers } = baseQueries({
            base,
            matches: query => matches[query] ?? [],
            read: async file => bodies[file.path],
            cache: file => ({ frontmatter: file === fern ? { priority: 3 } : { mood: 'sunny' } }),
        });
        const store = new ResourceStore(),
            resource = taskNotes(app);
        const lease = store.acquire(resource, { query: 'file.inFolder("Beds")', section: '# Tasks' }),
            newest = store.acquire(resource, { query: 'file.inFolder("Beds")', section: '# Tasks', newest: 1 });
        const answer = async (of: typeof lease, when: (rows: any[]) => boolean) => {
            for (let i = 0; i < 80; i++) {
                const state = of.snapshot;
                if (state.status === 'ready' && when(state.value as any[])) return state.value as any[];
                await wait(25);
            }
            throw new Error('no answer');
        };
        const seen = (rows: any[]) =>
            rows.map(row => [
                row.name,
                row.mood,
                row.tasks.map((task: any) => `${task.done ? 'x' : ' '} ${task.text}`),
            ]);
        try {
            assert.deepEqual(seen(await answer(lease, rows => rows.length === 2)), [
                ['2031-05-02', 'sunny', ['x Sow']],
                ['2031-05-01', 'sunny', ['  Rake']],
            ]);
            assert.deepEqual(seen(await answer(newest, rows => rows.length === 1)), [
                ['2031-05-02', 'sunny', ['x Sow']],
            ]);
            bodies[newer.path] = '# Tasks\n- [x] Sow\n- [ ] Thin carrots';
            changed.forEach(notify => notify(newer));
            assert.deepEqual(seen(await answer(lease, rows => rows[0].tasks.length === 2))[0], [
                '2031-05-02',
                'sunny',
                ['x Sow', '  Thin carrots'],
            ]);
            matches['file.inFolder("Beds")'] = [older, newer, fern];
            controllers[0].update();
            const rows = await answer(lease, list => list.length === 3);
            assert.deepEqual(
                seen(rows).map(([name]) => name),
                ['2031-05-02', '2031-05-01', 'Fern'],
            );
            assert.equal(rows[2].priority, 3);
            const kept = (resource.kept as Plain<any[]>).plain(rows);
            assert.deepEqual(JSON.parse(JSON.stringify(kept))[2], {
                name: 'Fern',
                tasks: [{ text: 'Mulch', done: false, heading: null, indent: 0 }],
                priority: 3,
            });
            assert.equal(store.acquire(resource, { query: ' ' }).snapshot.status, 'failed');
            assert.equal(store.acquire(resource, { query: 'x', newest: 0 }).snapshot.status, 'failed');
        } finally {
            lease.release();
            newest.release();
            store.dispose();
            disposeAllFeeds();
            global.window = saved.window;
            global.document = saved.document;
        }
    });

    await test('an element that declares leave and linger stays in place with its class for its linger once its view drops it; the others keep their nodes and the next ones go after it', async () => {
        const g = garden({ notes: {}, queries: {} }),
            list = new Cell(['a', 'b', 'c']);
        g.registry.resources.set('vault/letters', list.read);
        const el = g.mount(
            '<Read name="letters" from="vault/letters"/><html:ul><Each items={letters} as="letter" key={letter}><html:li class="row" leave="gone" linger={1000}>{letter}</html:li></Each></html:ul>',
        );
        await settle();
        const [a, b, c] = byClass(el, 'row');
        list.set(['a', 'c', 'd']);
        const left = Date.now();
        await settle();
        assert.equal(
            el.innerHTML,
            '<ul><li class="row">a</li><li class="row gone">b</li><li class="row">c</li><li class="row">d</li></ul>',
        );
        assert(byClass(el, 'row')[0] === a && byClass(el, 'row')[2] === c);
        list.set(['c', 'a', 'd']);
        await settle();
        assert.equal(
            el.innerHTML,
            '<ul><li class="row">c</li><li class="row">a</li><li class="row gone">b</li><li class="row">d</li></ul>',
        );
        await wait(1100 - (Date.now() - left));
        assert.equal(el.innerHTML, '<ul><li class="row">c</li><li class="row">a</li><li class="row">d</li></ul>');
        assert(!byClass(el, 'row').includes(b));
        assert.throws(() => compile({ path: 'x', text: '<html:p leave="gone">x</html:p>' }), /give both/);
        const bad = g.mount('<html:p leave="two classes" linger={5}>x</html:p>');
        await settle();
        assert.match(bad.innerHTML, /leave requires one class name/);
        g.dispose();
    });

    await test('the device Location keeps a value in local storage under its key, null while none is kept, and a State bound to it writes there and starts from it', async () => {
        const storage = vaultStorage(),
            store = new ResourceStore(),
            resource = deviceLocation(storage.app);
        const lease = store.acquire(resource, { key: 'garden:Home.md' });
        const handle = (lease.snapshot as { value: Handle }).value;
        assert.equal(handle.value, null);
        await handle.location.commit(handle.revision, { op: 'set', value: { open: true } });
        assert.equal(storage.stored.get('garden:Home.md'), '{"open":true}');
        const next = (lease.snapshot as { value: Handle }).value;
        await next.location.commit(next.revision, { op: 'set', path: ['shut'], value: false });
        await next.location.commit(next.revision, { op: 'toggle', path: ['open'] });
        assert.deepEqual(JSON.parse(storage.stored.get('garden:Home.md')!), { open: false, shut: false });
        lease.release();
        assert.deepEqual(
            (store.acquire(resource, { key: 'garden:Home.md' }).snapshot as { value: Handle }).value.value,
            { open: false, shut: false },
        );
        assert.equal(store.acquire(resource, { key: '' }).snapshot.status, 'failed');
        store.dispose();
        const g = garden({ notes: {}, queries: {} });
        g.storage.app.saveLocalStorage('garden:Home.md', 'kept');
        const el = g.mount(
            '<Read name="kept" from="obsidian/device" key="garden:Home.md"/><State name="word" in={kept} initial="fresh"><html:b>{word}<On event="click"><Invoke command="std/commit" location={state.word} operation="set" value="clicked"/></On></html:b></State>',
        );
        await settle();
        assert.equal(el.innerHTML, '<b>kept</b>');
        el.elements()[0].dispatch('click');
        await settle();
        assert.equal(el.innerHTML, '<b>clicked</b>');
        assert.equal(g.storage.stored.get('garden:Home.md'), '"clicked"');
        g.dispose();
    });

    await test('the collapsible brick draws a collapsible, toggles from its header unless an element there handles the click, and never when it cannot expand', async () => {
        const g = garden({ notes: {}, queries: {} }),
            flips: unknown[] = [];
        g.registry.commands.set('vault/flip', args => {
            flips.push(args.to);
        });
        const el =
            g.mount(`<collapsible class="bed" headerClass="bed-top" bodyClass="bed-body" collapsed={true}><On event="toggle"><Invoke command="vault/flip" to="open"/></On>
<template:header><html:span class="name">Fern</html:span><html:span class="link"><On event="click"/>Go</html:span></template:header><html:p>Mulch</html:p></collapsible>
<collapsible expandable={false}><On event="toggle"><Invoke command="vault/flip" to="never"/></On></collapsible>`);
        await settle();
        assert.equal(
            el.innerHTML,
            `<div class="c-collapsible bed collapsed"><div class="c-collapsible-header bed-top">${chevron}<span class="name">Fern</span><span class="link">Go</span></div><div class="c-collapsible-body bed-body"><p>Mulch</p></div></div>` +
                `<div class="c-collapsible is-empty collapsed"><div class="c-collapsible-header">${chevron}</div><div class="c-collapsible-body"></div></div>`,
        );
        const [, empty] = byClass(el, 'c-collapsible-header');
        bubble(byClass(el, 'name')[0], 'click');
        bubble(byClass(el, 'link')[0], 'click');
        bubble(empty, 'click');
        await settle();
        assert.deepEqual(flips, ['open']);
        g.dispose();
    });

    await test('a pill takes a heat tint: a hue from blue to red by a fraction held between 0 and 1, mixed with the accent', async () => {
        const g = garden({ notes: {}, queries: {} });
        const el = g.mount(
            '<pill heat={0.5}>3</pill><pill heat={2}>9</pill><pill heat={-1} accent={true}>0</pill><pill>1</pill>',
        );
        await settle();
        const tint = (hue: number) =>
            `background: color-mix(in srgb, hsl(${hue} 70% 52% / 0.55) 70%, hsla(var(--color-accent-hsl), 0.55))`;
        assert.equal(
            el.innerHTML,
            `<span class="c-pill" style="${tint(105)}">3</span><span class="c-pill" style="${tint(0)}">9</span><span class="c-pill accent" style="${tint(210)}">0</span><span class="c-pill">1</span>`,
        );
        g.dispose();
    });

    await test('a latest tier with ages counts each open task from the oldest note within months of 30 days holding its text, else from its own note', async () => {
        const call = (name: keyof typeof reminders, ...args: unknown[]) => positional(reminders[name], args) as any;
        const note = (name: string, body: string) => ({
            path: `Beds/${name}.md`,
            name,
            mtime: 0,
            tasks: tasks(body, ''),
        });
        const history = [
            note('2031-05-19', '- [ ] Water\n- [ ] New'),
            note('2031-05-01', '- [x] Water'),
            note('2031-01-01', '- [ ] Water'),
        ];
        const now = Date.UTC(2031, 4, 20, 12),
            aged = call('withAges', call('openTasks', [history[0]]), history, now, 2);
        assert.deepEqual(
            aged.map((task: any) => [task.text, task.age]),
            [
                ['Water', 19],
                ['New', 1],
            ],
        );
        assert.equal(noteTime('2031-05-01', 7), new Date('2031-05-01').getTime());
        assert.equal(noteTime('Fern', 7), 7);
        const g = garden({
            notes: Object.fromEntries(
                history.map(n => [
                    n.path,
                    { body: n.tasks.map(t => `- [${t.done ? 'x' : ' '}] ${t.text}`).join('\n') },
                ]),
            ),
            queries: { beds: history.map(n => n.path) },
        });
        g.clock.set(now);
        const el =
            g.mount(`<Read name="now" from="obsidian/clock" interval={3600000}/><Read name="tier0" from="obsidian/taskNotes" query="beds" newest={1}/><Read name="tier0history" from="obsidian/taskNotes" query="beds"/>
<reminders showAges={true} groups={array(record("label", "Today", "tasks", withAges(openTasks(tier0), tier0history, now, 2)))}/>`);
        await settle();
        assert.deepEqual(
            byClass(el, 'reminder-age').map(node => node.innerHTML),
            ['<span style="color: var(--text-muted); font-weight: bold">(19 days old)</span>'],
        );
        g.dispose();
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
