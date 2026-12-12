import { test } from 'node:test';
import { strict as assert } from 'assert';
import { Events } from './fixtures';
import { mountBlock } from './mount';
import { Cell } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore } from '../src/markup/kernel/resources';
import { Registry } from '../src/markup/view/registry';
import { NodeDriver } from '../src/markup/view/model';
import { Reconciler } from '../src/markup/view/reconcile';
import { catalog, CatalogEntry, sentence } from '../src/markup/view/catalog';
import { installPackage } from '../src/markup/package';
import { values } from '../src/markup/standard/values';
import { ComposedHost, fenced } from '../src/markup/adapters/obsidian/composed-host';
import { MarkupSidebarView } from '../src/markup/adapters/obsidian/sidebar';
import { callEdit, rewriteBlock } from '../src/markup/adapters/obsidian/edit';
import { chooseCall, dialogCommands, Modals } from '../src/markup/adapters/obsidian/dialogs';
import { MarkdownRenderChild, TFile } from './mocks/obsidian';
import { builtins } from './builtins';
import { blockElement } from './dom';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const settle = async () => {
    for (let i = 0; i < 12; i++) await wait(0);
};
const byClass = (root: { elements(): any[] }, name: string): any[] =>
    root.elements().filter(node => (node.getAttribute('class') ?? '').split(' ').includes(name));

/** A stand-in for Muuri: the items it holds in its order, what it was asked, and the layout its options compute; `dragged` moves an item and ends the drag. */
class FakeGrid {
    static made: FakeGrid[] = [];
    static ItemDrag = { defaultStartPredicate: () => true };
    static AutoScroller = { AXIS_Y: 2, smoothSpeed: () => 'speed' };
    items: { el: any; getElement(): any }[] = [];
    log: string[] = [];
    laid: { slots: number[]; styles: Record<string, string> } | undefined;
    destroyed = false;
    private handlers = new Map<string, (item: unknown) => void>();
    constructor(
        readonly element: any,
        readonly options: any,
    ) {
        FakeGrid.made.push(this);
    }
    private names = (els: any[]) => els.map(el => el.getAttribute('data-widget-id')).join(' ');
    getItems() {
        return [...this.items];
    }
    getItem(el: any) {
        return this.items.find(item => item.el === el) ?? null;
    }
    add(els: any[]) {
        this.items.push(...els.map(el => ({ el, getElement: () => el })));
        this.log.push(`add ${this.names(els)}`);
    }
    remove(items: { el: any }[]) {
        this.items = this.items.filter(item => !items.includes(item));
        this.log.push(`remove ${this.names(items.map(item => item.el))}`);
    }
    sort(items: { el: any }[]) {
        this.items = [...items] as any;
        this.log.push(`sort ${this.names(items.map(item => item.el))}`);
    }
    refreshItems() {}
    layout() {
        this.options.layout(this, 1, this.items, 0, 0, (laid: any) => {
            this.laid = laid;
        });
    }
    on(name: string, handler: (item: unknown) => void) {
        this.handlers.set(name, handler);
    }
    destroy() {
        this.destroyed = true;
    }
    dragged(from: number, to: number) {
        const [item] = this.items.splice(from, 1);
        this.items.splice(to, 0, item);
        this.handlers.get('dragEnd')!(item);
    }
}

/** Modal classes standing in for the plugin's: each records what it opened with and is answered, or dismissed, by the test. */
function fakeModals() {
    const opened: { kind: string; args: any[]; answer(value?: unknown): unknown; dismiss(): void; closed: boolean }[] = [];
    const modal = (kind: string, callback: (args: any[]) => (value: unknown) => unknown) =>
        class {
            constructor(...args: any[]) {
                const self = this as any;
                const record = {
                    kind,
                    args: args.slice(1),
                    closed: false,
                    answer: (value?: unknown) => {
                        const problems = callback(args)(value);
                        if (!(Array.isArray(problems) && problems.length)) self.close();
                        return problems;
                    },
                    dismiss: () => self.close(),
                };
                opened.push(record);
                self.record = record;
            }
            open() {}
            close() {
                (this as any).record.closed = true;
                (this as any).onClose();
            }
            onClose() {}
        };
    const modals = {
        form: modal('form', args => value => args[3].onSubmit(value)),
        confirm: modal('confirm', args => () => args[2]()),
        pick: modal('pick', args => value => args[3](value)),
    } as unknown as Modals;
    return { modals, opened, last: () => opened[opened.length - 1] };
}

/** An app over a few notes, with the workspace events a sidebar follows and a count of the layout saves it asks for. */
function workspace(active: string | null) {
    const listeners = new Events(),
        files = new Map<string, TFile>();
    const file = (path: string) => {
        if (!files.has(path))
            files.set(path, Object.assign(new TFile(), { path, basename: path.replace(/\.md$/, '') }));
        return files.get(path)!;
    };
    const { on, offref, emit } = listeners;
    const state = { active, saves: 0 };
    const app: any = {
        loadLocalStorage: () => null,
        saveLocalStorage: () => {},
        workspace: {
            onLayoutReady: (run: () => void) => run(),
            on,
            offref,
            getActiveFile: () => (state.active ? file(state.active) : null),
            requestSaveLayout: () => {
                state.saves++;
            },
        },
        vault: {
            on,
            offref,
            getAbstractFileByPath: (path: string) => file(path),
            getFiles: () => [],
            adapter: { exists: async () => false },
        },
        metadataCache: { on: () => ({}), offref: () => {}, getFileCache: () => null },
        plugins: { plugins: {} },
    };
    return {
        app,
        state,
        emit,
        activate: (path: string) => {
            state.active = path;
            emit('active-leaf-change', {});
        },
    };
}

/** The plugin's host over a workspace, with a fake grid and fake modals lent to it, and the block processor it registers. */
async function hosting(active: string | null = 'Beds/Fern.md') {
    const globals = globalThis as any,
        before = globals.document;
    globals.document = { createElement: () => ({ textContent: '', remove() {} }), head: { append() {} } };
    const space = workspace(active),
        disposers: (() => void)[] = [],
        dialogs = fakeModals();
    let processor!: (text: string, el: unknown, ctx: unknown) => Promise<void>;
    const plugin: any = {
        app: space.app,
        register: (dispose: () => void) => disposers.push(dispose),
        registerEvent: () => {},
        registerMarkdownCodeBlockProcessor: (_language: string, run: typeof processor) => {
            processor = run;
        },
    };
    FakeGrid.made.length = 0;
    const host = new ComposedHost(plugin, () => '', {
        Grid: FakeGrid as any,
        modals: dialogs.modals,
        scripts: {
            trusted: () => false,
            scope: () => {
                throw new Error('no script runs here');
            },
        },
    });
    let ids = 0;
    host.runtime.registry.commands.set('obsidian/uniqueId', () => `id-${++ids}`);
    host.runtime.install({
        path: 'Garden.component',
        text: `<Component name="plant" description="A plant and its height">
 <Arg name="name" type="string" default="Fern"/><Arg name="height" type="number" default={3}/><Arg name="tall" type="boolean" default={false}/>
 <html:p class="plant">{args.name + " " + args.height + if(args.tall, "!", "")}</html:p></Component>
<Component name="sprout"><html:i>sprout</html:i></Component>`,
    });
    const block = async (text: string, path = 'Beds/Moss.md') => {
        const { el } = blockElement(),
            child = new MarkdownRenderChild(el);
        await processor(text, el, { sourcePath: path, addChild: () => {}, getSectionInfo: () => ({ lineStart: 4 }) });
        return { el, unload: () => child.unload() };
    };
    const sidebar = async (state: { source: string; state: unknown }) => {
        const { el, doc } = blockElement(),
            view = new MarkupSidebarView({ app: space.app, contentEl: el } as any, host);
        await view.setState(state, {} as any);
        await settle();
        return { el, doc, view };
    };
    return {
        ...space,
        host,
        block,
        sidebar,
        dialogs,
        dispose() {
            disposers.forEach(dispose => dispose());
            globals.document = before;
        },
    };
}

async function main() {
    await test('one host serves a note block at its note and a sidebar that follows the active note, its root marked as a sidebar root', async () => {
        const h = await hosting();
        try {
            const { el } = await h.block('<html:b>{host.path} {host.place}</html:b>');
            await settle();
            assert.equal(el.getAttribute('class'), 'component');
            assert.equal(el.innerHTML, '<b>Beds/Moss.md note</b>');
            const { el: side, view } = await h.sidebar({
                source: '<html:b>{host.path} {host.place}</html:b>',
                state: null,
            });
            assert.equal(side.getAttribute('class'), 'in-sidebar component');
            assert.equal(side.innerHTML, '<b>Beds/Fern.md sidebar</b>');
            h.activate('Beds/Oak.md');
            await settle();
            assert.equal(side.innerHTML, '<b>Beds/Oak.md sidebar</b>');
            h.state.active = null;
            h.emit('active-leaf-change', {});
            await settle();
            assert.equal(side.innerHTML, '<b>Beds/Oak.md sidebar</b>');
            h.emit('rename', { path: 'Beds/Elm.md' }, 'Beds/Oak.md');
            await settle();
            assert.equal(side.innerHTML, '<b>Beds/Elm.md sidebar</b>');
            assert.equal(el.innerHTML, '<b>Beds/Moss.md note</b>');
            await view.onClose();
            assert.equal(side.innerHTML, '');
        } finally {
            h.dispose();
        }
    });

    await test('a note block keeps a press on a control from reaching the editor, and lets any other press through', async () => {
        const h = await hosting();
        try {
            const { el } = await h.block(
                '<html:label><html:input type="text"/><html:select/><html:button><html:b>go</html:b></html:button><html:textarea/><html:span>x</html:span></html:label>',
            );
            await settle();
            const [, input, select, button, bold, textarea, span] = el.elements();
            const stops = (target: unknown) =>
                ['click', 'mousedown', 'pointerdown', 'touchstart', 'touchend'].map(name => {
                    let stopped = false;
                    el.dispatch(name, {
                        target,
                        stopPropagation: () => {
                            stopped = true;
                        },
                    });
                    return stopped;
                });
            for (const control of [input, select, button, bold, textarea])
                assert.deepEqual(stops(control), Array(5).fill(true));
            assert.deepEqual(stops(span), Array(5).fill(false));
        } finally {
            h.dispose();
        }
    });

    await test('a sidebar keeps its source and the state its markup writes in its view state, asks for the workspace to be saved, and takes new state in place', async () => {
        const h = await hosting();
        try {
            const source =
                '<html:button>{host.state.value ?? 0}<On event="click"><Invoke command="std/commit" location={host.state} operation="increment"/></On></html:button>';
            const { el, view } = await h.sidebar({ source, state: 4 });
            assert.equal(el.innerHTML, '<button>4</button>');
            const button = el.elements()[0];
            button.dispatch('click');
            await settle();
            assert.deepEqual(
                [view.getState(), h.state.saves, el.innerHTML],
                [{ source, state: 5 }, 1, '<button>5</button>'],
            );
            await view.setState({ source, state: 9 }, {} as any);
            await settle();
            assert.equal(el.elements()[0], button);
            assert.deepEqual([el.innerHTML, h.state.saves], ['<button>9</button>', 1]);
            await view.setState({ source: '<sprout/>', state: null }, {} as any);
            await settle();
            assert.deepEqual([el.innerHTML, el.getAttribute('data-component-key')], ['<i>sprout</i>', 'sprout']);
            await view.setState({ source: '<html:b>', state: null }, {} as any);
            await settle();
            assert.match(
                el.innerHTML,
                /^<pre class="component-error">component-markup-sidebar:1:2: Missing <\/html:b><\/pre>$/,
            );
        } finally {
            h.dispose();
        }
    });

    await test("a sidebar's tab shows the title and icon of the component its source calls, else the call's name as a sentence and a puzzle", async () => {
        const h = await hosting();
        try {
            const tab = async (source: string) => {
                const { view } = await h.sidebar({ source, state: null });
                return [view.getDisplayText(), view.getIcon()];
            };
            assert.deepEqual(
                [await tab('<widget-space/>'), await tab('<std:progress-bar/>'), await tab('<sprout/>'), await tab('<html:b/>')],
                [
                    ['Widget space', 'layout-grid'],
                    ['Progress bar', 'bar-chart-2'],
                    ['Sprout', 'puzzle'],
                    ['Component', 'puzzle'],
                ],
            );
        } finally {
            h.dispose();
        }
    });

    await test("a made node holds its call's content in its own layer: placed inside it, patched in place, laid out after each commit, and gone with the node", async () => {
        const registry = new Registry(),
            store = new ResourceStore(),
            owner = new Lifetime(),
            log: string[] = [];
        builtins(registry);
        const box: NodeDriver = {
            args: {
                label: { type: 'string', required: true, params: {} },
                content: { type: 'view', required: false, params: {} },
                ping: { type: 'action', required: false, params: {} },
            },
            make(props, life, doc, _anchor, act) {
                const node = doc.createElement('section'),
                    inner = doc.createElement('div');
                node.setAttribute('title', String(props.label));
                node.append(inner);
                log.push(`make ${props.label}`);
                life.own(() => log.push('dispose'));
                return {
                    node,
                    update: next => {
                        node.setAttribute('title', String(next.label));
                        log.push(`update ${next.label}`);
                    },
                    content: {
                        parent: inner,
                        place: content => {
                            log.push(
                                `place ${Array.from(inner.childNodes).filter((n: any) => n.nodeType === 1).length} ${content?.textContent ?? (content as any)?.innerHTML}`,
                            );
                            act('ping', { at: log.length });
                        },
                    },
                };
            },
        };
        const bare: NodeDriver = {
            args: { content: { type: 'view', required: false, params: {} } },
            make: (_props, _life, doc) => ({ node: doc.createElement('hr') }),
        };
        installPackage(registry, { namespace: 'vault', sources: [], elements: { box, bare } }, () => () => {});
        const items = new Cell(['a', 'b']),
            label = new Cell('one'),
            pings = new Cell(0);
        registry.resources.set('vault/items', items.read);
        registry.resources.set('vault/label', label.read);
        registry.resources.set('vault/pings', pings.read);
        registry.commands.set('vault/pinged', () => {
            pings.set(pings.value + 1);
        });
        const dom = blockElement(),
            { el } = dom;
        const mount = (text: string) =>
            mountBlock(
                { registry, store, owner, properties: { key: () => '', open: (_input, sink) => sink.ready(null) } },
                { path: 'Block.md', text },
                'Host.md',
                dom,
            );
        mount(
            '<Read name="items" from="items"/><Read name="label" from="label"/><box label={label}><On event="ping"><Invoke command="pinged"/></On><Each items={items} as="item" key={item}><html:i>{item}</html:i></Each></box>',
        );
        await settle();
        assert.equal(el.innerHTML, '<section title="one"><div><i>a</i><i>b</i></div></section>');
        const [first] = el.elements().filter((node: any) => node.localName === 'i');
        items.set(['c', 'a']);
        await settle();
        assert.equal(el.innerHTML, '<section title="one"><div><i>c</i><i>a</i></div></section>');
        assert.equal(el.elements().filter((node: any) => node.localName === 'i')[1], first);
        label.set('two');
        await settle();
        assert.equal(el.innerHTML, '<section title="two"><div><i>c</i><i>a</i></div></section>');
        assert.deepEqual(
            log.filter(line => !line.startsWith('place')),
            ['make one', 'update two'],
        );
        assert.deepEqual(
            log.filter(line => line.startsWith('place')).map(line => line.split(' ')[1]),
            ['2', '2', '2'],
        );
        assert.ok(pings.value >= 2);
        items.set([]);
        await settle();
        assert.equal(el.innerHTML, '<section title="two"><div></div></section>');
        owner.dispose();
        assert.deepEqual([log.at(-1), el.innerHTML], ['dispose', '']);
        const { el: other } = blockElement(),
            reconciler = new Reconciler(other, new Lifetime(), { action: () => false });
        assert.throws(
            () =>
                reconciler.commit([
                    {
                        kind: 'dom',
                        key: 'bare',
                        driver: bare,
                        props: {},
                        children: [{ kind: 'text', key: 'x', text: 'x' }],
                    },
                ]),
            /This element holds no content/,
        );
        store.dispose();
    });

    await test("the widget grid gives Muuri its configuration and masonry, holds the items in their order under its skeleton until they are laid out and again while out of view, reports a drag's new order through its action, and goes with its call", async () => {
        const h = await hosting();
        try {
            const { el, doc } = await h.sidebar({
                source: '<widget-space columns={2}/>',
                state: [
                    { id: 'w1', component: 'plant', args: { name: 'Fern' } },
                    { id: 'w2', component: 'plant', args: { name: 'Oak' } },
                    { id: 'w3', component: 'sprout', args: {} },
                ],
            });
            const grid = FakeGrid.made[0],
                gridEl = byClass(el, 'widget-space-grid')[0];
            assert.equal(grid.element, gridEl);
            const { layout: _layout, dragAutoScroll, dragStartPredicate, ...options } = grid.options;
            assert.deepEqual(options, {
                items: '.widget-item',
                dragEnabled: true,
                dragSortHeuristics: { sortInterval: 100, minDragDistance: 10, minBounceBackAngle: 1 },
                layoutDuration: 0,
                dragSort: true,
                dragSortPredicate: { threshold: 50, action: 'move' },
            });
            assert.deepEqual(dragAutoScroll, {
                targets: [{ element: byClass(el, 'widget-space-container')[0], priority: 0, axis: 2 }],
                threshold: 50,
                speed: 'speed',
            });
            assert.equal(dragStartPredicate({}, {}), true);
            assert.deepEqual(grid.log, ['add w1 w2 w3']);
            doc.boxes.set('widget-space-grid', { left: 0, top: 0, width: 400, height: 0 });
            doc.boxes.set('widget-item', { left: 0, top: 0, width: 192, height: 50 });
            grid.layout();
            assert.deepEqual(grid.laid, {
                id: 1,
                items: grid.items,
                slots: [0, 0, 200, 0, 0, 58],
                styles: { height: '116px' },
            });
            assert.equal(byClass(el, 'widget-skeleton').length, 3);
            const container = byClass(el, 'widget-space-container')[0],
                skeleton = byClass(el, 'widget-space-skeleton')[0];
            await wait(60);
            await settle();
            assert.equal(gridEl.getAttribute('class'), 'widget-space-grid initial-load-done transitions-enabled');
            assert.equal(skeleton.style.display, 'none');
            doc.intersect(container, false);
            assert.equal(skeleton.style.display, 'grid');
            doc.intersect(container, true);
            assert.equal(skeleton.style.display, 'grid');
            await settle();
            assert.equal(skeleton.style.display, 'none');
            grid.dragged(2, 0);
            await settle();
            assert.deepEqual(
                byClass(el, 'widget-item').map(item => item.getAttribute('data-widget-id')),
                ['w3', 'w1', 'w2'],
            );
            assert.deepEqual(
                grid.items.map(item => item.el.getAttribute('data-widget-id')),
                ['w3', 'w1', 'w2'],
            );
            assert.deepEqual(grid.log, ['add w1 w2 w3']);
            grid.dragged(1, 1);
            await settle();
            assert.deepEqual(
                byClass(el, 'widget-item').map(item => item.getAttribute('data-widget-id')),
                ['w3', 'w1', 'w2'],
            );
            h.dispose();
            assert.equal(grid.destroyed, true);
        } finally {
            h.dispose();
        }
    });

    await test('the catalog lists every definition as plain data in title order, through presets, and again when one is registered or removed', async () => {
        const registry = new Registry(),
            store = new ResourceStore();
        builtins(registry);
        installPackage(
            registry,
            { namespace: 'std', sources: [], resources: { catalog: catalog(registry) }, functions: values },
            () => () => {},
        );
        const off = registry.install(
            {
                path: 'Garden.component',
                text: `<Component name="plant" title="Garden Plant" icon="sprout" description="A plant">
 <Arg name="label" type="string" required={true} description="What the plant is called"/><Arg name="height" type="number" default={3}/><Arg name="tags" type="list" default={array("a")}/><Arg name="where" type="string" default={host.path}/>
 <Arg name="none" type="any" default={null}/><Arg name="content" type="view"/>
 <Arg name="lazy" type="any" default={if(true, 7, host.path)}/><Arg name="missing" type="any" default={undefined}/>
 <Arg name="failed" type="any" default={missingFunction()}/><html:p/></Component>
<Preset name="fern" of="plant" label="Fern" height={7}/>
<Component name="leaf" part={true}><html:p/></Component>
<Preset name="frond" of="leaf"/>`,
            },
            'vault',
        );
        const lease = store.acquire(registry.resources.get('std/catalog') as Resource<void, CatalogEntry[]>, undefined);
        const entries = () => (lease.snapshot as { value: CatalogEntry[] }).value;
        const plant = entries().find(entry => entry.id === 'vault/plant')!,
            fern = entries().find(entry => entry.id === 'vault/fern')!;
        assert.deepEqual(plant, {
            id: 'vault/plant',
            name: 'plant',
            title: 'Garden Plant',
            icon: 'sprout',
            description: 'A plant',
            args: [
                { name: 'label', type: 'string', required: true, description: 'What the plant is called' },
                { name: 'height', type: 'number', required: false, default: 3 },
                { name: 'tags', type: 'list', required: false, default: ['a'] },
                { name: 'where', type: 'string', required: false },
                { name: 'none', type: 'any', required: false, default: null },
                { name: 'content', type: 'view', required: false },
                { name: 'lazy', type: 'any', required: false, default: 7 },
                { name: 'missing', type: 'any', required: false, default: undefined },
                { name: 'failed', type: 'any', required: false },
            ],
            placeable: true,
        });
        assert.deepEqual(
            ['vault/leaf', 'vault/frond', 'std/kanban-card', 'std/flyout'].map(
                id => entries().find(entry => entry.id === id)!.placeable,
            ),
            [false, false, false, false],
        );
        const places = entries().find(entry => entry.id === 'std/places')!,
            kanban = entries().find(entry => entry.id === 'std/kanban')!,
            cards = entries().find(entry => entry.id === 'std/cards')!;
        assert.deepEqual(
            [cards.placeable, cards.args.map(arg => arg.name), cards.args[0]],
            [
                true,
                ['source', 'layout', 'image', 'sortBy', 'limit', 'showFilter', 'status'],
                { name: 'source', type: 'any', required: true, description: 'Folder path to find notes, or a Bases query' },
            ],
        );
        assert.deepEqual(
            ['std/row-cards', 'std/panel-cards', 'std/tile-cards', 'std/cards-layout', 'std/source-rows'].map(
                id => entries().find(entry => entry.id === id)!.placeable,
            ),
            [false, false, false, false, false],
        );
        assert.deepEqual(
            [places.placeable, places.args[0], kanban.placeable, kanban.args.slice(0, 2)],
            [
                true,
                { name: 'source', type: 'any', required: true, description: 'Folder path to find places, or a Bases query' },
                true,
                [
                    { name: 'items', type: 'list', required: false },
                    { name: 'source', type: 'string', required: false, description: 'Folder path to find items (e.g. "Projects"), or a Bases query' },
                ],
            ],
        );
        assert.deepEqual(
            [fern.title, fern.icon, fern.description, fern.args.slice(0, 2)],
            [
                'Fern',
                'sprout',
                'A plant',
                [
                    { name: 'label', type: 'string', required: false, default: 'Fern', description: 'What the plant is called' },
                    { name: 'height', type: 'number', required: false, default: 7 },
                ],
            ],
        );
        const clock = entries().find(entry => entry.id === 'std/clock')!;
        assert.deepEqual(
            [clock.title, clock.icon, clock.description],
            ['Clock', 'clock', 'A digital, analog, binary or matrix clock'],
        );
        assert.deepEqual(
            ['daily-nav', 'leetcode-log-attempt', 'discord:status', 'showHTMLTitle'].map(sentence),
            ['Daily nav', 'Leetcode log attempt', 'Discord status', 'Show HTML title'],
        );
        assert.deepEqual(
            entries().map(entry => entry.title),
            [...entries().map(entry => entry.title)].sort((a, b) => a.localeCompare(b)),
        );
        const shadow = registry.install(
            { path: 'Clock.component', text: '<Component name="clock"><html:p/></Component>' },
            'vault',
        );
        assert.deepEqual(
            entries()
                .filter(entry => entry.id.endsWith('/clock'))
                .map(entry => [entry.id, entry.name]),
            [
                ['vault/clock', 'clock'],
                ['std/clock', 'std:clock'],
            ],
        );
        shadow();
        off();
        assert.equal(
            entries().some(entry => entry.id === 'vault/plant'),
            false,
        );
        lease.release();
        store.dispose();
    });

    await test('the modal commands pick a choice, edit arguments as a typed record keeping what the form does not show, and confirm; a dismissed one answers nothing', async () => {
        const dialogs = fakeModals(),
            commands = dialogCommands({} as any, dialogs.modals),
            context = { event: {} };
        const plant: CatalogEntry = {
            id: 'vault/plant',
            name: 'plant',
            title: 'Plant',
            icon: null,
            description: 'A plant',
            placeable: true,
            args: [
                { name: 'name', type: 'string', required: true },
                { name: 'height', type: 'number', required: false, default: 3 },
                { name: 'tall', type: 'boolean', required: false },
                { name: 'tags', type: 'list', required: false },
                { name: 'soil', type: 'any', required: true },
                { name: 'mood', type: 'any', required: false },
            ],
        };
        const choices = [
            { title: 'Plant', description: 'A plant' },
            { title: 'sprout', description: null },
        ];
        const picked = commands.pick({ title: 'Add Widget', items: choices }, context) as Promise<unknown>;
        assert.deepEqual([dialogs.last().kind, dialogs.last().args.slice(0, 2)], ['pick', ['Add Widget', choices]]);
        dialogs.last().answer(choices[1]);
        assert.equal(await picked, choices[1]);
        const dismissed = commands.pick({ title: 'Add Widget', items: choices }, context) as Promise<unknown>;
        dialogs.last().dismiss();
        assert.equal(await dismissed, null);
        const edited = commands.editArgs(
            { definition: plant, values: { name: 'Fern', height: 3, tags: ['a'] }, submit: 'Update Widget' },
            context,
        ) as Promise<unknown>;
        const [name, args, options] = dialogs.last().args;
        assert.deepEqual(
            [name, args, options.submitText, options.initialArgs],
            ['Plant', [...plant.args.slice(0, 3), plant.args[4]], 'Update Widget', { name: 'Fern', height: '3' }],
        );
        dialogs.last().answer({ name: 'Oak', height: ' 12 ', tall: 'true', soil: ' loam ' });
        assert.deepEqual(await edited, { tags: ['a'], name: 'Oak', height: 12, tall: true, soil: ' loam ' });
        const bed = { ...plant, args: [...plant.args, { name: 'rows', type: 'list', required: true }] };
        await assert.rejects(
            commands.editArgs({ definition: bed, values: {} }, context) as Promise<unknown>,
            /Plant needs rows, which the form cannot fill/,
        );
        const kept = commands.editArgs({ definition: bed, values: { rows: [1] } }, context) as Promise<unknown>;
        dialogs.last().answer({ name: 'Ash', soil: 'clay' });
        assert.deepEqual(await kept, { rows: [1], name: 'Ash', soil: 'clay' });
        const cleared = commands.editArgs(
            { definition: plant, values: { name: 'Fern', height: 3, soil: 'clay' } },
            context,
        ) as Promise<unknown>;
        dialogs.last().answer({ name: 'Fern', height: '', soil: 'clay' });
        assert.deepEqual(await cleared, { name: 'Fern', soil: 'clay' });
        const wrong = commands.editArgs({ definition: plant, values: { height: 3 } }, context) as Promise<unknown>,
            form = dialogs.last();
        assert.deepEqual(
            [form.answer({ height: 'tall', tall: 'yes', colour: 'red' }), form.closed],
            [
                [
                    'There is no argument colour',
                    'Missing required arguments: name, soil',
                    'height requires a number, not tall',
                    'tall requires true or false, not yes',
                ],
                false,
            ],
        );
        assert.deepEqual([form.answer({ name: 'Ash', height: '3', soil: 'loam' }), form.closed], [[], true]);
        assert.deepEqual(await wrong, { name: 'Ash', height: 3, soil: 'loam' });
        const left = commands.editArgs({ definition: plant, values: {} }, context) as Promise<unknown>;
        dialogs.last().dismiss();
        assert.equal(await left, null);
        const sure = commands.confirm({ message: 'Remove plant widget?' }, context) as Promise<unknown>;
        assert.deepEqual(dialogs.last().args, ['Remove plant widget?', dialogs.last().args[1]]);
        dialogs.last().answer();
        const unsure = commands.confirm({ message: 'Remove plant widget?' }, context) as Promise<unknown>;
        dialogs.last().dismiss();
        assert.deepEqual([await sure, await unsure], [true, false]);
    });

    await test('a person writes a call by picking a placeable component and filling its form, text quoted and the rest as expressions, for a component block', async () => {
        const dialogs = fakeModals(),
            entry = (name: string, args: CatalogEntry['args'], placeable = true): CatalogEntry => ({
                id: `vault/${name}`,
                name,
                title: name,
                icon: null,
                description: null,
                args,
                placeable,
            });
        const catalog = [
            entry('plant', [
                { name: 'name', type: 'string', required: true },
                { name: 'height', type: 'number', required: false },
            ]),
            entry('leaf', [], false),
            entry('sprout', []),
        ];
        const call = chooseCall({} as any, dialogs.modals, 'Place Component', catalog, 'Insert Code Block');
        assert.deepEqual(
            dialogs.last().args[1].map((choice: CatalogEntry) => choice.name),
            ['plant', 'sprout'],
        );
        dialogs.last().answer(catalog[0]);
        await settle();
        assert.equal(dialogs.last().args[2].submitText, 'Insert Code Block');
        dialogs.last().answer({ name: 'Oak "tall" {x}', height: '9' });
        assert.equal(
            fenced((await call)!),
            '```component\n<plant name="Oak &quot;tall&quot; &#123;x&#125;" height={9}/>\n```',
        );
        const bare = chooseCall({} as any, dialogs.modals, 'Place Component', catalog, 'Insert Code Block');
        dialogs.last().answer(catalog[2]);
        assert.equal(await bare, '<sprout/>');
    });

    await test("a source whose root is one call has that call's arguments edited in the form, only the attributes changed rewritten in place", async () => {
        const h = await hosting();
        try {
            const edit = (text: string) =>
                callEdit(h.app, h.dialogs.modals, h.host.runtime.registry, { path: 'Beds/Moss.md', text });
            const text = '<plant\n  name="Fern"   height={fm.height + 1}\n  tall={false}>\n <!-- kept -->\n</plant>';
            const plant = edit(text)!;
            const edited = plant.edit();
            assert.deepEqual(
                [plant.title, h.dialogs.last().args[0], h.dialogs.last().args[2].initialArgs],
                ['Plant', 'Plant', { name: 'Fern', height: '{fm.height + 1}', tall: 'false' }],
            );
            h.dialogs.last().answer({ name: 'Oak {x}', height: '{fm.height + 1}', tall: '' });
            assert.equal(
                await edited,
                '<plant\n  name="Oak &#123;x&#125;"   height={fm.height + 1}>\n <!-- kept -->\n</plant>',
            );
            const kept = plant.edit();
            h.dialogs.last().answer({ name: 'Fern', height: '{fm.height + 1}', tall: 'false' });
            assert.equal(await kept, text);
            const wrong = plant.edit(),
                form = h.dialogs.last();
            assert.deepEqual(form.answer({ name: 'Fern', height: '{fm.height}' }), ['height requires a number, not {fm.height}']);
            form.dismiss();
            assert.equal(await wrong, null);
            assert.deepEqual(
                ['<plant/><sprout/>', '<html:p/>', '<sprout/>', '<plant', '<Import name="p" from="vault/plant"/>\n<p/>'].map(
                    source => edit(source)?.title,
                ),
                [undefined, undefined, undefined, undefined, 'Plant'],
            );
            const note = 'intro\n```component\n<plant/>\n```\noutro';
            assert.equal(
                rewriteBlock(note, { lineStart: 1, lineEnd: 3 }, '<plant/>', '<plant name="Oak"/>'),
                'intro\n```component\n<plant name="Oak"/>\n```\noutro',
            );
            assert.throws(
                () => rewriteBlock(note, { lineStart: 1, lineEnd: 3 }, '<sprout/>', '<plant/>'),
                /The block changed while it was being edited/,
            );
            const views: unknown[] = [],
                items: { title: string; icon: string; click(): void }[] = [];
            const { el, doc } = blockElement(),
                view = new MarkupSidebarView(
                    { app: h.app, contentEl: el, setViewState: async (state: unknown) => views.push(state) } as any,
                    h.host,
                );
            await view.setState({ source: '<plant name="Fern"/>', state: 3 }, {} as any);
            const menu = {
                addItem(build: (item: any) => void) {
                    const item: any = {
                        setTitle: (title: string) => ((item.title = title), item),
                        setIcon: (icon: string) => ((item.icon = icon), item),
                        onClick: (click: () => void) => ((item.click = click), item),
                    };
                    build(item);
                    items.push(item);
                },
            };
            view.onPaneMenu(menu as any, 'more-options');
            assert.deepEqual(
                items.map(item => [item.title, item.icon]),
                [['Edit component arguments', 'settings']],
            );
            const saves = h.state.saves;
            items[0].click();
            h.dialogs.last().answer({ name: 'Oak' });
            await settle();
            assert.deepEqual(
                [views, h.state.saves],
                [[{ type: 'component-markup-sidebar', state: { source: '<plant name="Oak"/>', state: 3 } }], saves + 1],
            );
            void doc;
        } finally {
            h.dispose();
        }
    });

    await test('a widget space draws its DOM, its widgets kept as plain data in the sidebar state: added, edited, removed and reordered with stable ids', async () => {
        const h = await hosting();
        try {
            const { el, view, doc } = await h.sidebar({
                source: '<widget-space/>',
                state: [
                    { id: 'w1', component: 'plant', args: { name: 'Fern' } },
                    { id: 'w2', component: 'weather', args: { city: 'Rome' } },
                ],
            });
            await wait(60);
            await settle();
            const item = (id: string, body: string, key: string) =>
                `<div class="widget-item in-sidebar" data-widget-id="${id}"><div class="widget-content component" data-widget-id="${id}" data-component-key="${key}">${body}</div></div>`;
            const missing = item(
                'w2',
                '<div class="component-error" role="alert">No component named weather is installed</div>',
                'weather',
            );
            const skeleton =
                '<div class="widget-space-skeleton"><div class="widget-skeleton"></div><div class="widget-skeleton"></div><div class="widget-skeleton"></div></div>';
            assert.equal(
                el.innerHTML,
                `<div class="widget-space-container"><div class="widget-space-grid initial-load-done transitions-enabled">${item('w1', '<p class="plant">Fern 3</p>', 'plant')}${missing}</div>${skeleton}</div>`,
            );
            assert.deepEqual(
                [
                    el.getAttribute('class'),
                    el.getAttribute('data-component-key'),
                    el.style.getPropertyValue('position'),
                ],
                ['in-sidebar component', 'widget-space', 'relative'],
            );
            const container = byClass(el, 'widget-space-container')[0],
                grid = byClass(el, 'widget-space-grid')[0];
            doc.dispatch('dblclick', container);
            await settle();
            assert.deepEqual(
                [
                    h.dialogs.last().kind,
                    h.dialogs.last().args[0],
                    h.dialogs.last().args[1].map((choice: CatalogEntry) => choice.name),
                ],
                [
                    'pick',
                    'Add widget',
                    [
                        'calendar',
                        'cards',
                        'clock',
                        'countdown',
                        'kanban',
                        'launcher',
                        'media',
                        'navigate',
                        'note-embed',
                        'places',
                        'plant',
                        'progress-bar',
                        'property-button',
                        'property-status',
                        'random-media',
                        'reminders',
                        'sprout',
                        'timeline',
                        'analytics',
                    ],
                ],
            );
            h.dialogs.last().answer(h.dialogs.last().args[1].find((choice: CatalogEntry) => choice.name === 'plant'));
            await settle();
            assert.deepEqual([h.dialogs.last().kind, h.dialogs.last().args[2].submitText], ['form', 'Add widget']);
            h.dialogs.last().answer({ name: 'Oak', height: '9' });
            await settle();
            assert.deepEqual(view.getState().state, [
                { id: 'w1', component: 'plant', args: { name: 'Fern' } },
                { id: 'w2', component: 'weather', args: { city: 'Rome' } },
                { id: 'id-1', component: 'plant', args: { name: 'Oak', height: 9 } },
            ]);
            assert.deepEqual(
                byClass(el, 'plant').map(node => node.innerHTML),
                ['Fern 3', 'Oak 9'],
            );
            const prevented: string[] = [],
                press = (name: string, target: any, button: number) =>
                    doc.dispatch(name, target, { button, preventDefault: () => prevented.push(name) });
            press('mousedown', byClass(el, 'plant')[1], 0);
            press('mousedown', byClass(el, 'plant')[1], 1);
            await settle();
            assert.deepEqual(
                [prevented, h.dialogs.last().args[2].initialArgs, h.dialogs.last().args[2].submitText],
                [['mousedown'], { name: 'Oak', height: '9' }, 'Update widget'],
            );
            h.dialogs.last().answer({ name: 'Oak', height: '9', tall: 'true' });
            await settle();
            assert.deepEqual((view.getState().state as any[])[2], {
                id: 'id-1',
                component: 'plant',
                args: { name: 'Oak', height: 9, tall: true },
            });
            assert.deepEqual(
                byClass(el, 'plant').map(node => node.innerHTML),
                ['Fern 3', 'Oak 9!'],
            );
            const opened = h.dialogs.opened.length;
            press('mousedown', byClass(el, 'widget-content')[1], 1);
            await settle();
            assert.equal(h.dialogs.opened.length, opened);
            press('contextmenu', byClass(el, 'plant')[0], 2);
            await settle();
            assert.deepEqual([h.dialogs.last().kind, h.dialogs.last().args[0]], ['confirm', 'Remove plant widget?']);
            h.dialogs.last().dismiss();
            await settle();
            assert.equal((view.getState().state as any[]).length, 3);
            press('contextmenu', byClass(el, 'plant')[0], 2);
            await settle();
            h.dialogs.last().answer();
            await settle();
            assert.deepEqual(
                (view.getState().state as any[]).map(widget => widget.id),
                ['w2', 'id-1'],
            );
            assert.deepEqual(
                el
                    .elements()
                    .filter((node: any) => node.getAttribute('role') === 'alert')
                    .map((node: any) => node.innerHTML),
                ['No component named weather is installed'],
            );
            FakeGrid.made[0].dragged(1, 0);
            await settle();
            assert.deepEqual(view.getState().state, [
                { id: 'id-1', component: 'plant', args: { name: 'Oak', height: 9, tall: true } },
                { id: 'w2', component: 'weather', args: { city: 'Rome' } },
            ]);
            assert.deepEqual(
                byClass(el, 'widget-item').map(node => node.getAttribute('data-widget-id')),
                ['id-1', 'w2'],
            );
            assert.equal(grid.elements().filter((node: any) => node.localName === 'p').length, 1);
            assert.deepEqual(FakeGrid.made[0].log, ['add w1 w2', 'add id-1', 'remove w1']);
            assert.ok(h.state.saves >= 4);
        } finally {
            h.dispose();
        }
    });

    await test('in a note a widget space shows its layout read-only, and writes a layout bound to a property of the note', async () => {
        const h = await hosting();
        try {
            const { el } = await h.block(
                '<widget-space columns={2} layout={array(record("id", "a", "component", "plant", "args", record("name", "Ivy")))}/>',
            );
            await settle();
            const content = byClass(el, 'widget-content')[0],
                prevented: string[] = [];
            assert.equal(content.innerHTML, '<p class="plant">Ivy 3</p>');
            assert.equal(byClass(el, 'widget-item')[0].getAttribute('class'), 'widget-item');
            const doc = content.ownerDocument;
            doc.dispatch('contextmenu', content, { button: 2, preventDefault: () => prevented.push('contextmenu') });
            doc.dispatch('mousedown', content, { button: 1, preventDefault: () => prevented.push('mousedown') });
            doc.dispatch('dblclick', byClass(el, 'widget-space-container')[0]);
            await settle();
            assert.deepEqual(
                [prevented, h.dialogs.opened.length, FakeGrid.made[0].options.dragStartPredicate({}, {})],
                [[], 0, false],
            );
            const saved = new Cell<unknown>([{ id: 'a', component: 'plant', args: {} }]);
            h.host.runtime.registry.resources.set('vault/saved', {
                key: () => '',
                open: (_input, sink, lifetime) =>
                    saved.read.open(
                        undefined,
                        { ready: () => sink.ready(saved.handle()), pending: () => {}, fail: () => {} },
                        lifetime,
                    ),
            });
            const bound = await h.block('<Read name="saved" from="saved"/><widget-space layout={saved}/>');
            await settle();
            byClass(bound.el, 'widget-content')[0].ownerDocument.dispatch(
                'contextmenu',
                byClass(bound.el, 'widget-content')[0],
                { button: 2 },
            );
            await settle();
            h.dialogs.last().answer();
            await settle();
            assert.deepEqual([saved.value, byClass(bound.el, 'widget-item').length], [[], 0]);
        } finally {
            h.dispose();
        }
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
