import { test } from 'node:test';
import { baseQueries, records, sampleRows } from './fixtures';
import { strict as assert } from 'assert';
import { compile } from '../src/markup/authoring/compile';
import { parseMarkup, MarkupElement } from '../src/markup/authoring/markup';
import { patchAttributes } from '../src/markup/authoring/patch';
import { compileExpression } from '../src/markup/expression';
import { Cell, Handle, Patch, same } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { PassContext } from '../src/markup/kernel/mount';
import { Lease, Plain, Resource, ResourceStore, Sink } from '../src/markup/kernel/resources';
import { Evaluator, NoteProperty } from '../src/markup/view/evaluate';
import { Closure, Environment } from '../src/markup/view/model';
import { Registry } from '../src/markup/view/registry';
import { positional, pure } from '../src/markup/pure';
import { domProperty, nativeTag } from '../src/markup/view/dom-policy';
import { HostBinding } from '../src/markup/view/host-binding';
import { obsidianPackage } from '../src/markup/adapters/obsidian/capabilities';
import { noteRow, queryRows } from '../src/markup/adapters/obsidian/rows';
import { commit } from '../src/markup/standard/commit';
import { Notice, TFile } from './mocks/obsidian';
import { ComposedRuntime } from '../src/markup/composed';
import { builtins } from './builtins';
import { blockElement, iconElement } from './dom';
import { mountBlock } from './mount';
import { values } from '../src/markup/standard/values';
import { installPackage } from '../src/markup/package';
import { tasks } from '../src/markup/standard/tasks';
import { sectionText } from '../src/markup/standard/sections';
import { inlineTokens } from '../src/markup/standard/inline';
import { bookmarkFunctions, bookmarks, openBookmark } from '../src/markup/adapters/obsidian/bookmarks';
import { disposeAllFeeds } from '../src/markup/adapters/obsidian/bases';
import { views } from './views';
import { scriptViews, untrusted } from './scripts';
import { time } from '../src/markup/standard/time';
import { dailyNotePath, dailyNoteSettings, openDailyNote } from '../src/markup/adapters/obsidian/daily-notes';

const moment: typeof import('moment') = require('moment');
const source = (text: string) => ({ path: 'Test.component', text });
const bricks = `<Component name="button"><Arg name="label" type="string" default="Button"/><Arg name="activate" type="action"/>
 <html:button type="button">{args.label}<On event="click"><Invoke action={args.activate}/></On></html:button></Component>
<Component name="meter"><Arg name="progress" type="number" default={0}/><html:progress value={args.progress}/></Component>
<Component name="collection"><Arg name="items" type="list" required={true}/><Arg name="item" type="view" required={true} let:row="record"/>
 <Each items={args.items} as="row" key={row.id}><Slot name="item" row={row}/></Each></Component>`;
function fixture() {
    const owner = new Lifetime(),
        store = new ResourceStore(),
        registry = new Registry();
    builtins(registry);
    const props = new Map<string, Cell>(),
        frontmatter: Record<string, Record<string, unknown>> = {},
        locations = new Map<string, Cell>();
    const properties: Resource<NoteProperty, unknown> = {
        key: input => JSON.stringify([input.path, input.property]),
        open: (input, sink) => sink.ready(frontmatter[input.path]?.[input.property] ?? null),
    };
    const evaluator = new Evaluator(registry, properties);
    registry.resources.set('obsidian/property', properties);
    registry.resources.set('obsidian/propertyLocation', {
        key: input => JSON.stringify([input.path, input.property]),
        equal: same,
        open: (input: NoteProperty, sink, lifetime) => {
            const key = `${input.path}#${input.property}`;
            if (!locations.has(key))
                locations.set(key, new Cell<unknown>(frontmatter[input.path]?.[input.property] ?? null));
            const cell = locations.get(key)!;
            cell.read.open(
                undefined,
                Sink.contramap(sink, () => cell.handle()),
                lifetime,
            );
        },
    } as Resource<NoteProperty, Handle>);
    const pass: PassContext = {
        lifetime: owner,
        read: (r, i) => {
            const lease = store.acquire(r, i);
            owner.own(() => lease.release());
            return lease.snapshot;
        },
        ready: async (r, i) => {
            const lease = store.acquire(r, i);
            owner.own(() => lease.release());
            const state = lease.snapshot;
            if (state.status !== 'ready') throw new Error('not ready');
            return state.value;
        },
    };
    const env: Environment = { vars: { host: { path: 'Host.md', title: 'Today' } }, imports: {}, namespace: 'vault' };
    const install = (text: string) =>
        compile(source(text)).definitions.forEach(def => registry.register({ ...def, id: `vault/${def.id}` }));
    install(bricks);
    registry.functions.set(
        'vault/take',
        pure(['items', 'count'], ({ items, count }) => (items as unknown[]).slice(0, Number(count))),
    );
    registry.commands.set('vault/commit', ({ location, operation, value }) => {
        const handle = location as Handle;
        return handle.location.commit(handle.revision, { op: operation as Patch['op'], value });
    });
    return {
        owner,
        store,
        registry,
        evaluator,
        properties,
        pass,
        env,
        props,
        frontmatter,
        locations,
        install,
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}
type Fixture = ReturnType<typeof fixture>;
/** A definition rendered for a host note, as models. */
function view(f: Fixture, name: string, args: Record<string, unknown> = {}, path = 'Host.md'): any[] {
    const env = { ...f.env, vars: { host: { path } } };
    const bound = f.evaluator.definition(
        f.registry.definitions.get(f.registry.resolve(name, {}, 'vault'))!,
        args,
        env,
        f.pass,
    );
    return f.evaluator.body(bound.body, bound.env, f.pass, 'root');
}
/** Element and text models as HTML, styles in declaration order. */
function html(models: any[]): string {
    return models
        .map(model => {
            if (model.kind === 'text') return model.text;
            if (model.kind !== 'element') return '';
            const tag = model.tag.slice(5),
                style = Object.entries(model.styles)
                    .map(([name, value]) => `${name}: ${value}`)
                    .join('; ');
            const attributes =
                Object.entries(model.props)
                    .map(([name, value]) => ` ${name}="${value}"`)
                    .join('') + (style ? ` style="${style}"` : '');
            return `<${tag}${attributes}>${html(model.children)}</${tag}>`;
        })
        .join('');
}
const present = (props: Record<string, unknown>) =>
    Object.entries(props)
        .filter(([, value]) => value != null && value !== false)
        .map(([name, value]) => ` ${name}="${value === true ? '' : value}"`);
const declarations = (styles: Record<string, unknown>) =>
    Object.entries(styles)
        .filter(([, value]) => value != null)
        .map(([name, value]) => `${name}: ${value}`)
        .join('; ');
/** Models as HTML: a Host lands on the element its content renders into, `host` holding what lands on the block. */
function expand(models: any[]): { html: string; host: string } {
    const block: string[] = [];
    const visit = (models: any[], on: string[]): string =>
        models
            .map(model => {
                if (model.kind === 'text') return model.text;
                if (model.kind === 'host') {
                    on.push(...present(model.props));
                    return '';
                }
                if (model.kind === 'boundary') return visit(model.children, on);
                const tag = model.tag.slice(5),
                    own = present(model.props),
                    style = declarations(model.styles);
                if (style) own.push(` style="${style}"`);
                const inner = visit(model.children, own);
                return `<${tag}${own.join('')}>${['img', 'hr'].includes(tag) ? '' : `${inner}</${tag}>`}`;
            })
            .join('');
    const html = visit(models, block);
    return { html, host: block.join('') };
}
/** A block's markup rendered for the host note. */
function block(f: Fixture, markup: string, vars: Record<string, unknown> = {}) {
    return expand(
        f.evaluator.body(compile(source(markup)).body, { ...f.env, vars: { ...f.env.vars, ...vars } }, f.pass, 'root'),
    );
}
/** The models of every call's content, in document order. */
function contents(models: any[]): any[] {
    return models.flatMap(model => (model.kind === 'boundary' ? contents(model.children) : [model]));
}
/** A block mounted as the plugin mounts one, into a fake element. */
function mounted(f: Fixture, markup: string) {
    return mountBlock(f, source(markup), 'Host.md');
}
const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
};
/** The cards sort comparator, for rows. */
const oldSort = (field: string) => (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const av = a[field],
        bv = b[field],
        an = Number(av),
        bn = Number(bv);
    if (!isNaN(an) && !isNaN(bn)) return bn - an;
    return String(bv ?? '').localeCompare(String(av ?? ''));
};
/** A vault with one folder, as the entry and rows resources answer it: every query reads the rows, and is recorded as written. */
function folderSource(f: Fixture, folder: string, rows: Cell<Record<string, unknown>[]>) {
    const queries: string[] = [];
    f.registry.resources.set('obsidian/entry', {
        key: (input: { path: string }) => input.path,
        open: (input: { path: string }, sink: Sink<unknown>) =>
            sink.ready(input.path === folder ? { kind: 'folder', path: folder, files: [] } : null),
    });
    f.registry.resources.set('obsidian/rows', {
        key: (input: { query: string }) => input.query,
        open: (input: { query: string }, sink: Sink<unknown>, lifetime: Lifetime) => {
            queries.push(input.query);
            rows.read.open(undefined, sink, lifetime);
        },
    });
    return queries;
}
/** A folder of pictures as the vault resources answer it: entries, sizes and resource URLs, every size known. */
function pictures(f: Fixture, folder: string, names: string[]) {
    const files = names.map(name => ({
        path: `${folder}/${name}`,
        name,
        basename: name.replace(/\.\w+$/, ''),
        extension: name.split('.').pop()!,
    }));
    const entries: Record<string, unknown> = {
        [folder]: { kind: 'folder', path: folder, files },
        ...Object.fromEntries(files.map(file => [file.path, { kind: 'file', ...file }])),
    };
    f.registry.resources.set('obsidian/entry', {
        key: input => input.path,
        open: (input: { path: string }, sink) => sink.ready(entries[input.path] ?? null),
    });
    f.registry.resources.set('obsidian/mediaSize', {
        key: input => input.path,
        open: (input: { path: string }, sink) => sink.ready({ width: 40 + input.path.length, height: 30 }),
    });
    const path = (value: unknown) => {
        const text = String(value ?? '').replace(/^\[\[|\]\]$/g, '');
        return files.some(file => file.path === text) ? text : null;
    };
    f.registry.functions.set(
        'obsidian/filePath',
        pure(['value', 'sourcePath'], ({ value }) => path(value)),
    );
    f.registry.functions.set(
        'obsidian/image',
        pure(['value', 'sourcePath'], ({ value }) => path(value) && `app://${path(value)}`),
    );
    return files.map(file => file.path);
}
/** The Obsidian bookmark and row parts a launcher reads, over cells a test sets, with every bookmark it opens recorded. */
function launcherHost(f: Fixture) {
    const { doc } = blockElement(),
        bookmarked = new Cell<unknown>(null),
        rows = new Map<string, Cell<unknown>>(),
        opened: unknown[] = [];
    const query = (text: string) => {
        if (!rows.has(text)) rows.set(text, new Cell<unknown>([]));
        return rows.get(text)!;
    };
    const queried: Resource<{ query: string }, unknown> = {
        key: input => input.query,
        open: (input, sink, lifetime) => query(input.query).read.open(undefined, sink, lifetime),
    };
    installPackage(
        f.registry,
        {
            namespace: 'obsidian',
            sources: [],
            functions: bookmarkFunctions,
            resources: { bookmarks: bookmarked.read, rows: queried },
            commands: {
                openBookmark: args => {
                    opened.push(args);
                },
            },
            elements: {
                icon: iconElement(doc),
            },
        },
        () => () => {},
    );
    return { bookmarked, query, opened };
}
const svg = (name: string) => `<svg class="lucide-${name}"></svg>`;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const picked = (paths: string[], seed = 'Host.md') => values.pick.invoke({ items: paths, seed }) as string;
const pictureHtml = (path: string, kind = 'img') => {
    const width = 40 + path.length,
        size = ` width="${width}" height="30" style="contain: size; contain-intrinsic-size: ${width}px 30px; height: auto"`;
    return kind === 'img'
        ? `<img src="app://${path}" referrerpolicy="no-referrer"${size}></img>`
        : `<video src="app://${path}" autoplay="" loop="" muted=""${size}></video>`;
};
function element(classes: string[] = [], attributes: Record<string, string> = {}, styles: Record<string, string> = {}) {
    const names = new Set(classes),
        attrs = new Map(Object.entries(attributes)),
        css = new Map(Object.entries(styles));
    return {
        classList: {
            contains: (token: string) => names.has(token),
            add: (token: string) => {
                names.add(token);
            },
            remove: (token: string) => {
                names.delete(token);
            },
        },
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => {
            attrs.set(name, value);
        },
        removeAttribute: (name: string) => {
            attrs.delete(name);
        },
        style: {
            getPropertyValue: (name: string) => css.get(name) ?? '',
            getPropertyPriority: () => '',
            setProperty: (name: string, value: string) => {
                css.set(name, value);
            },
            removeProperty: (name: string) => {
                css.delete(name);
            },
        },
        state: () => ({ classes: [...names], attributes: Object.fromEntries(attrs), styles: Object.fromEntries(css) }),
    };
}
/** A note body as the metadata cache lists its headings: every `#` line, fenced or not, is good enough for these texts. */
const headingsOf = (text: string) =>
    text.split('\n').flatMap((line, at) => {
        const m = /^(#{1,6}) (.*)$/.exec(line);
        return m ? [{ level: m[1].length, heading: m[2], line: at }] : [];
    });
/** The timeline over days and notes held in cells, with every Obsidian capability it uses answered in memory. */
function timelineFixture(
    days: string[],
    bodies: Record<string, string>,
    elsewhere: Record<string, { path: string; tasks: string[] }[]> = {},
) {
    const f = fixture(),
        { doc } = blockElement(),
        opened: unknown[] = [],
        links: unknown[] = [],
        queries: unknown[] = [],
        windows: unknown[] = [];
    installPackage(
        f.registry,
        {
            namespace: 'obsidian',
            sources: [],
            elements: {
                icon: iconElement(doc),
            },
        },
        () => () => {},
    );
    f.registry.commands.set('obsidian/open', args => {
        opened.push(args);
    });
    f.registry.commands.set('obsidian/openLink', args => {
        links.push(args);
    });
    f.registry.functions.set(
        'obsidian/dateFormat',
        pure(['value', 'pattern'], ({ value, pattern }) => `${pattern}:${value}`),
    );
    f.registry.functions.set(
        'obsidian/timestamp',
        pure(['value'], ({ value }) => new Date(`${value}T00:00:00`).getTime()),
    );
    f.registry.resources.set('obsidian/clock', new Cell(0).read);
    const rows = new Cell(
            days.map(path => ({
                path,
                name: path
                    .split('/')
                    .pop()!
                    .replace(/\.\w+$/, ''),
            })),
        ),
        notes = new Cell(bodies),
        history = new Cell(elsewhere);
    const follow =
        <T>(cell: Cell<T>, answer: (value: T) => unknown) =>
        (sink: { ready(value: unknown): void }, lifetime: Lifetime) =>
            cell.read.open(
                undefined,
                { ready: value => sink.ready(answer(value)), pending: () => {}, fail: () => {} },
                lifetime,
            );
    f.registry.resources.set('obsidian/rows', {
        key: input => input.query,
        open: (input: { query: string }, sink, lifetime) => {
            queries.push(input.query);
            follow(rows, value => value)(sink, lifetime);
        },
    });
    f.registry.resources.set('obsidian/tasks', {
        key: input => JSON.stringify(input),
        equal: same,
        open: (input: { path: string; section: string }, sink, lifetime) =>
            follow(notes, value => tasks(value[input.path], input.section))(sink, lifetime),
    });
    f.registry.resources.set('obsidian/section', {
        key: input => JSON.stringify(input),
        equal: same,
        open: (input: { path: string; heading: string }, sink, lifetime) =>
            follow(notes, value => sectionText(value[input.path], headingsOf(value[input.path]), input.heading))(
                sink,
                lifetime,
            ),
    });
    f.registry.resources.set('vault/done', {
        key: input => JSON.stringify(input),
        equal: same,
        open: (input: { start: number; end: number }, sink, lifetime) => {
            windows.push(input);
            const day = new Date(input.start),
                name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
            follow(history, value => value[name] ?? [])(sink, lifetime);
        },
    });
    return { ...f, rows, notes, history, opened, links, queries, windows };
}
const icon = '<svg class="lucide-notebook-pen"></svg>';
const dayCard = (
    path: string,
    date: string,
    parts: { journal?: string; open?: boolean; tasks?: string; elsewhere?: string } = {},
) => {
    const toggle = parts.open ? 'Hide journal' : 'Show journal';
    return (
        `<div class="note-card" data-file-path="${path}"><div class="note-header"><div class="note-date">${date}</div>` +
        (parts.journal === undefined
            ? ''
            : `<button class="dropdown-button${parts.open ? ' open' : ''}" data-file-path="${path}" aria-label="${toggle}" aria-expanded="${!!parts.open}" title="${toggle}" type="button">${icon}</button>`) +
        '</div>' +
        (parts.tasks ?? '') +
        (parts.elsewhere ?? '') +
        (parts.journal === undefined
            ? ''
            : `<div class="journal-content${parts.open ? ' visible' : ''}" data-file-path="${path}"><div class="journal-content-inner"><div class="journal-text">${parts.journal}</div></div></div>`) +
        '</div>'
    );
};
const taskList = (items: string[]) =>
    `<ul class="tl-task-list" role="list">${items.map(item => `<li class="task-item"><span class="task-text">${item}</span></li>`).join('')}</ul>`;
const withDone = '<Read name="done" from="vault/done" start={day.start} end={day.end}/><timeline-done notes={done}/>';
const timelineHtml = (cards: string) =>
    `<div class="timeline-container"><div class="timeline-content">${cards}</div></div>`;
const byClass = (root: { elements(): any[] }, name: string) =>
    root.elements().filter(node => (node.getAttribute('class') ?? '').split(' ').includes(name));

async function main() {
    await test('the standard package installs its definitions and functions and uninstalls them', () => {
        const registry = new Registry(),
            off = builtins(registry);
        assert(
            registry.definitions.has('std/navigate') &&
                registry.functions.has('std/isoDate') &&
                registry.functions.has('std/basename'),
        );
        off();
        assert(!registry.definitions.has('std/navigate') && !registry.functions.has('std/isoDate'));
    });
    await test('navigate renders the daily-nav buttons for the host note day and opens its neighbours', async () => {
        const f = fixture(),
            opened: Record<string, unknown>[] = [];
        f.registry.functions.set(
            'obsidian/dateFormat',
            pure(['value', 'pattern'], ({ value, pattern }) => `${pattern}:${value}`),
        );
        f.registry.resources.set('obsidian/clock', new Cell(new Date(2030, 0, 15).getTime()).read);
        f.registry.commands.set('obsidian/openOrCreate', args => {
            opened.push(args);
        });
        f.install(
            '<Preset name="day-links" of="navigate" folder="Days" template="Templates/Day.md" dateFormat="MMMM Do"/>',
        );
        const render = (id: string, path: string) => {
            const bound = f.evaluator.definition(
                f.registry.definitions.get(id)!,
                {},
                { ...f.env, vars: { host: { path } } },
                f.pass,
            );
            return f.evaluator.body(bound.body, bound.env, f.pass, 'root') as any[];
        };
        const [container] = render('std/navigate', 'Journal/2024-03-01.md');
        assert.equal(container.tag, 'html:div');
        assert.deepEqual(container.props, { class: 'daily-nav-container' });
        assert.deepEqual(
            container.children.map(button => [
                button.tag,
                button.props,
                button.children.map(child => [child.kind, child.text]),
            ]),
            [
                [
                    'html:button',
                    { class: 'daily-nav yesterday', type: 'button', tabindex: '0' },
                    [['text', 'YYYY-MM-DD:2024-02-29']],
                ],
                [
                    'html:button',
                    { class: 'daily-nav tomorrow', type: 'button', tabindex: '0' },
                    [['text', 'YYYY-MM-DD:2024-03-02']],
                ],
            ],
        );
        await f.evaluator.action(container.children[0].actions.click, {}, f.pass);
        assert.deepEqual(opened.pop(), { folder: 'Journal', name: '2024-02-29', template: '' });
        const [preset] = render('vault/day-links', 'Inbox/Meeting.md');
        assert.deepEqual(
            preset.children.map(button => button.children[0].text),
            ['MMMM Do:2030-01-14', 'MMMM Do:2030-01-16'],
        );
        await f.evaluator.action(preset.children[1].actions.click, {}, f.pass);
        assert.deepEqual(opened.pop(), { folder: 'Days', name: '2030-01-16', template: 'Templates/Day.md' });
        f.dispose();
    });
    await test('strict markup expressions use the existing grammar, lazy paths and no fallback', () => {
        const used: string[] = [];
        assert.equal(
            compileExpression('if(args.ok, 3 + 4, fm.other)').evaluate(path => {
                used.push(path);
                return path === 'args.ok';
            }),
            7,
        );
        assert.deepEqual(used, ['args.ok']);
        assert.throws(() => compileExpression('fetch("url")').evaluate(() => undefined));
        assert.equal(
            compileExpression('false && fm.other').evaluate(() => assert.fail('unselected read')),
            false,
        );
    });
    await test('declarations compile through the user compiler and action/view args default empty', () => {
        const f = fixture();
        const result = f.evaluator.definition(f.registry.definitions.get('vault/button')!, {}, f.env, f.pass);
        assert.equal((result.env.vars.args as any).activate.sort, 'action');
        assert.equal((result.env.vars.args as any).activate.body.length, 0);
        assert.throws(
            () => f.evaluator.definition(f.registry.definitions.get('vault/meter')!, { progress: '12' }, f.env, f.pass),
            /requires number/,
        );
        f.dispose();
    });
    await test('flat bindings preserve typed values and reject declarations after views', () => {
        const f = fixture();
        f.props.set('rows', new Cell([1, 2, 3]));
        const program = compile(
            source(
                '<Read name="rows" from="test/rows"/><Let name="few" value={take(rows, 2)}/><html:p>{length(few)}</html:p>',
            ),
        );
        f.registry.resources.set('test/rows', f.props.get('rows')!.read);
        const model = f.evaluator.body(program.body, f.env, f.pass, 'root');
        assert.equal((model[0] as any).children[0].text, '2');
        assert.throws(() => compile(source('<html:p/><Read name="a" from="x"/>')));
        f.dispose();
    });
    await test('Let binds one value expression; functions are called only inside braces', () => {
        const f = fixture();
        const model = f.evaluator.body(
            compile(source('<Let name="day" value={std:addDays(isoDate("2024-12-31"), 1)}/><Text>{day}</Text>')).body,
            f.env,
            f.pass,
            'root',
        )[0] as any;
        assert.equal(model.children[0].text, '2025-01-01');
        assert.throws(() => compile(source('<Let name="x" apply="ceil" value={1.5}/>')), /Unexpected apply/);
        assert.throws(() => compile(source('<Let name="x"/>')), /Missing value/);
        f.dispose();
    });
    await test('Arg action binds an On closure, Invoke forwards it, State commits through a command', async () => {
        const f = fixture();
        const program = compile(
            source(
                '<State name="draft" initial={0}><button label="Add"><On event="activate"><Invoke command="commit" location={state.draft} operation="increment" value={1}/></On></button><html:output>{draft}</html:output></State>',
            ),
        );
        const candidate = f.evaluator.prepare(e => e.body(program.body, f.env, f.pass, 'root'));
        candidate.accept();
        const [native] = contents(candidate.models);
        const caller = native.actions.click.env.vars.args.activate as Closure;
        await f.evaluator.action(native.actions.click, {}, f.pass);
        const next = f.evaluator.prepare(e => e.body(program.body, f.env, f.pass, 'root')).models;
        assert.equal((next[1] as any).children[0].text, '1');
        await assert.rejects(() => f.evaluator.action(caller, {}, f.pass), /Location changed/);
        f.dispose();
    });
    await test('typed view arguments close over caller bindings and read the slot parameters their Arg declares', () => {
        const f = fixture();
        f.install(
            '<Component name="wrap"><Arg name="item" type="view" let:row="string"/><Slot name="item" row="child"/></Component>',
        );
        assert.equal(
            block(f, '<wrap><template:item><html:b>{args.title + row}</html:b></template:item></wrap>', {
                args: { title: 'parent-' },
            }).html,
            '<b>parent-child</b>',
        );
        f.dispose();
    });
    await test('mixed text preserves spaces between interpolations without rendering structural indentation', () => {
        const f = fixture();
        const p = compile(source('<html:p>{1} {"entry"}</html:p>\n  <html:b/>'));
        const models = f.evaluator.body(p.body, f.env, f.pass, 'root');
        assert.equal((models[0] as any).children.map(n => n.text).join(''), '1 entry');
        assert.equal(models.length, 2);
        f.dispose();
    });
    await test('presets of presets are late-bound and invocation arguments win', () => {
        const f = fixture();
        f.props.set('title', new Cell('Today'));
        f.install(
            '<Component name="label"><Arg name="text" type="string"/><html:b>{args.text}</html:b></Component><Preset name="one" of="label" text={host.title}/><Preset name="two" of="one"/>',
        );
        const def = f.registry.definitions.get('vault/two')!;
        const bound = f.evaluator.definition(def, { text: 'Override' }, f.env, f.pass);
        assert.equal((bound.env.vars.args as any).text, 'Override');
        const late = f.evaluator.definition(def, {}, f.env, f.pass);
        assert.equal((late.env.vars.args as any).text, 'Today');
        f.dispose();
    });
    await test('Each keys are stable across reorder and duplicate keys fail', () => {
        const f = fixture(),
            p = compile(source('<Each items={args.items} as="item" key={item.id}><html:b>{item.name}</html:b></Each>'));
        const a = { id: 'a', name: 'A' },
            b = { id: 'b', name: 'B' };
        const run = items => f.evaluator.body(p.body, { ...f.env, vars: { args: { items } } }, f.pass, 'root');
        const before = run([a, b]),
            after = run([b, a]);
        assert.equal(before[0].key, after[1].key);
        assert.throws(() => run([a, a]), /Duplicate Each key/);
        f.dispose();
    });
    await test('bindings, unsafe native attributes and invalid action concepts diagnose at source', () => {
        assert.equal(compile(source('<Event name="activate"/>')).body[0].kind, 'call'); // No built-in Event concept.
        assert.throws(() => compile(source('<html:script/>')), /Unsupported/);
        assert.throws(() => compile(source('<html:button onclick="run()"/>')), /use On/i);
    });
    await test('attribute edits preserve siblings, CRLF, children, comments and empty/false/zero values', () => {
        const text =
            '<columns>\r\n<!-- comment -->\r\n<progress-bar progress={1}/><progress-bar progress={1}/>\r\n</columns>';
        const doc = parseMarkup(source(text)),
            nodes = (doc.children[0] as MarkupElement).children.filter(n => n.kind === 'element') as MarkupElement[];
        const edited = patchAttributes(source(text), nodes[1].id, [
            { name: 'progress', value: '{0}' },
            { name: 'showLabel', value: '{false}' },
            { name: 'title', value: '""' },
        ]);
        assert.equal(
            edited,
            text.replace(
                '<progress-bar progress={1}/>\r\n',
                '<progress-bar progress={0} showLabel={false} title=""/>\r\n',
            ),
        );
        assert.throws(() => patchAttributes(source(text), nodes[0].id, [{ name: 'progress', value: '"x"/><evil' }]));
    });
    await test('unregistering an older registration never resurrects it after newer versions unload', () => {
        const f = fixture(),
            definition = compile(source('<Component name="example"><html:p/></Component>')).definitions[0];
        const a = f.registry.register({ ...definition, id: 'vault/example' });
        const b = f.registry.register({ ...definition, id: 'vault/example' });
        a();
        const c = f.registry.register({ ...definition, id: 'vault/example' });
        b();
        assert(f.registry.definitions.has('vault/example'));
        c();
        assert(!f.registry.definitions.has('vault/example'));
        f.dispose();
    });
    await test('lowering produces typed fields, required control values and exclusive Invoke targets', () => {
        const terms = compile(
            source(
                '<Read name="rows" from="rows" limit={3}/><Each items={rows} as="row" key={row.id}><Text>{row.id}</Text></Each>',
            ),
        ).body;
        assert.equal(terms[0].kind, 'read');
        if (terms[0].kind === 'read') {
            assert.equal(terms[0].resource, 'rows');
            assert('limit' in terms[0].args);
            assert(!('attrs' in terms[0]));
        }
        for (const text of [
            '<Each as="row" key={row.id}/>',
            '<Each items={rows} as="row"/>',
            '<Choose/>',
            '<State name="draft"/>',
            '<Invoke command="x" action={args.a}/>',
        ])
            assert.throws(() => compile(source(text)));
    });
    await test('components, functions, resources and commands share import > local > std resolution', async () => {
        const f = fixture();
        for (const ns of ['std', 'vault', 'other']) {
            f.registry.functions.set(
                ns + '/pick',
                pure(['value'], ({ value }) => ns + value),
            );
            f.registry.resources.set(ns + '/pick', new Cell(ns).read);
            f.registry.commands.set(ns + '/pick', ({ value }) => ns + value);
            f.registry.register({ ...compile(source('<Component name="pick"/>')).definitions[0], id: ns + '/pick' });
        }
        for (const domain of ['definitions', 'functions', 'resources', 'commands'] as const) {
            assert.equal(f.registry.resolve('pick', {}, 'vault', f.pass, domain), 'vault/pick');
            assert.equal(f.registry.resolve('pick', { pick: 'other/pick' }, 'vault', f.pass, domain), 'other/pick');
            assert.equal(f.registry.resolve('pick', {}, 'unknown', f.pass, domain), 'std/pick');
            assert.equal(f.registry.resolve('std:pick', {}, 'vault', f.pass, domain), 'std/pick');
            assert.throws(() => f.registry.resolve('pick', { pick: 'missing/pick' }, 'vault', f.pass, domain));
            assert.equal(f.registry.find('absent', {}, 'vault', f.pass, domain), undefined);
        }
        const env = { ...f.env, imports: { chosen: 'other/pick' } };
        const model = f.evaluator.body(
            compile(
                source(
                    '<Let name="a" value={chosen(4)}/><Read name="b" from="chosen"/><Text>{a}:{chosen(4)}:{b}:{std:pick(4)}</Text>',
                ),
            ).body,
            env,
            f.pass,
            'root',
        )[0] as any;
        assert.equal(model.children.map(n => n.text).join(''), 'other4:other4:other:std4');
        let result;
        f.registry.commands.set('other/capture', ({ value }) => {
            result = value;
        });
        await f.evaluator.action(
            {
                sort: 'action',
                env: { ...env, imports: { ...env.imports, save: 'other/capture' } },
                body: compile(source('<Invoke command="save" value="done"/>')).body,
            },
            {},
            f.pass,
        );
        assert.equal(result, 'done');
        f.dispose();
    });
    await test('host values are ordinary lexical bindings with no legacy reads or static definition path', () => {
        const f = fixture();
        f.install('<Component name="host-label"><Text>{host.path}</Text></Component>');
        const def = f.registry.definitions.get('vault/host-label')!;
        for (const path of ['First.md', 'Renamed.md']) {
            const bound = f.evaluator.definition(def, {}, { ...f.env, vars: { host: { path } } }, f.pass);
            const model = f.evaluator.body(bound.body, bound.env, f.pass, 'root')[0] as any;
            assert.equal(model.children[0].text, path);
        }
        for (const expr of ['file.title', '__SELF__', '__TITLE__', '__DIR__'])
            assert.throws(
                () => f.evaluator.body(compile(source('<Text>{' + expr + '}</Text>')).body, f.env, f.pass, 'root'),
                /Unknown binding/,
            );
        f.dispose();
    });
    await test('default and preset functions resolve in their declaration namespace', () => {
        const f = fixture();
        f.registry.functions.set(
            'vault/label',
            pure([], () => 'local'),
        );
        f.registry.functions.set(
            'other/label',
            pure([], () => 'imported'),
        );
        f.install(
            '<Component name="base"><Import name="label" from="other/label"/><Arg name="text" type="string" default={label()}/></Component><Preset name="preset" of="base" text={label()}/>',
        );
        const caller = { ...f.env, namespace: 'std' };
        const base = f.evaluator.definition(f.registry.definitions.get('vault/base')!, {}, caller, f.pass);
        assert.equal((base.env.vars.args as any).text, 'imported');
        const preset = f.evaluator.definition(f.registry.definitions.get('vault/preset')!, {}, caller, f.pass);
        assert.equal((preset.env.vars.args as any).text, 'local');
        f.dispose();
    });
    await test('logical operators short circuit', () => {
        for (const [text, expected] of [
            ['false && fm.bad', false],
            ['true || fm.bad', true],
            ['1 ?? fm.bad', 1],
        ] as const)
            assert.equal(
                compileExpression(text).evaluate(() => assert.fail('unselected lookup')),
                expected,
            );
        assert(!('references' in compileExpression('args.x')));
    });
    await test('markup equality is strict value equality, with null and undefined one absent value', () => {
        const registry = new Registry();
        builtins(registry);
        const value = (code: string) =>
            compileExpression(code).evaluate(
                path => (path === 'null' ? null : undefined),
                (name, args) => registry.function(name, {}, 'vault')(args),
            );
        assert.equal(value('"2026-11-01" == "2026-11-02"'), false);
        assert.equal(value('"2026 A.md" != "2026 B.md"'), true);
        assert.equal(value('1 == "1"'), false);
        assert.equal(value('"Done" == "done"'), false);
        assert.equal(value('null == undefined'), true);
        assert.equal(value('args.missing == null'), true);
        assert.equal(value('undefined != null'), false);
        assert.equal(value('null == ""'), false);
        assert.equal(value('undefined == 0'), false);
        assert.equal(value('undefined == false'), false);
        assert.equal(value('isoDate("2026-11-01") == "2026-11-01"'), true);
    });
    await test('one DOM policy rejects unsafe names and URLs, and accepts ordinary dynamic properties', () => {
        for (const key of ['onclick', 'innerHTML', 'srcdoc', '__proto__', 'bad name'])
            assert.throws(() => domProperty(key));
        assert.throws(() => domProperty('href', ' javascript:alert(1)'));
        assert.throws(() => nativeTag('html:script'));
        domProperty('aria-label', 'Hello');
        domProperty('href', 'obsidian://open');
    });
    await test('state reachability is candidate-owned; discarded passes cannot sweep live cells', async () => {
        const f = fixture(),
            program = compile(
                source(
                    '<Choose when={args.show}><State name="draft" initial={0}><html:button><On event="click"><Invoke command="commit" location={state.draft} operation="increment" value={1}/></On>{draft}</html:button></State></Choose>',
                ),
            );
        const render = show =>
            f.evaluator.prepare(e => e.body(program.body, { ...f.env, vars: { args: { show } } }, f.pass, 'root'));
        const first = render(true);
        first.accept();
        await f.evaluator.action((first.models[0] as any).actions.click, {}, f.pass);
        const hidden = render(false); // stale candidate never accepted
        const next = render(true);
        assert.equal((next.models[0] as any).children[0].text, '1');
        next.accept();
        assert.equal(hidden.models.length, 0);
        render(false).accept();
        assert.equal((render(true).models[0] as any).children[0].text, '0');
        f.dispose();
    });
    await test('CSS attributes lower separately, use explicit units and preserve null/zero', () => {
        const f = fixture();
        const program = compile(
            source('<html:div class="fixed" css:width={px(0)} css:height={null} css:--progress={percent(12.5)}/>'),
        );
        assert.equal(program.body[0].kind, 'element');
        const model = f.evaluator.body(program.body, f.env, f.pass, 'root')[0] as any;
        assert.deepEqual(model.props, { class: 'fixed' });
        assert.deepEqual(model.styles, { width: '0px', height: null, '--progress': '12.5%' });
        assert.throws(() => compile(source('<html:div css:hover:color="red"/>')), /Invalid CSS/);
        assert.throws(
            () => f.evaluator.body(compile(source('<Text>{px("12")}</Text>')).body, f.env, f.pass, 'root'),
            /finite number/,
        );
        f.dispose();
    });
    await test('Arg body defaults close over all callee args/imports; supplied views keep caller scope', () => {
        const f = fixture();
        f.registry.functions.set(
            'other/prefix',
            pure(['value'], ({ value }) => 'default-' + value),
        );
        // Add a typed row input through the same compiler; the body default precedes title deliberately.
        const actual = compile(
            source(
                '<Component name="wrap"><Import name="prefix" from="other/prefix"/><Arg name="item" type="view" let:row="record"><Text>{prefix(args.title) + row.name}</Text></Arg><Arg name="title" type="string" default="callee-"/><Arg name="row" type="record" required={true}/><Slot name="item" row={args.row}/></Component>',
            ),
        ).definitions[0];
        f.registry.register({ ...actual, id: 'vault/wrap' });
        const bound = f.evaluator.definition({ ...actual, id: 'vault/wrap' }, { row: { name: 'row' } }, f.env, f.pass);
        const models = f.evaluator.body(bound.body, bound.env, f.pass, 'root') as any[];
        assert.equal(models[0].children[0].text, 'default-callee-row');
        assert.equal(
            block(
                f,
                '<wrap row={host.row}><template:item><Text>{args.title + row.name}</Text></template:item></wrap>',
                { args: { title: 'caller-' }, host: { row: { name: 'row' } } },
            ).html,
            '<span>caller-row</span>',
        );
        f.dispose();
    });
    await test('Arg action defaults are lazy callee closures and explicit supplied actions win', async () => {
        const f = fixture();
        let captured;
        f.registry.commands.set('other/capture', ({ value }) => {
            captured = value;
        });
        const def = compile(
            source(
                '<Component name="press"><Import name="save" from="other/capture"/><Arg name="activate" type="action"><Invoke command="save" value={args.label}/></Arg><Arg name="label" type="string" default="callee"/></Component>',
            ),
        ).definitions[0];
        const bound = f.evaluator.definition({ ...def, id: 'vault/press' }, {}, f.env, f.pass);
        assert.equal(captured, undefined);
        await f.evaluator.action((bound.env.vars.args as any).activate, {}, f.pass);
        assert.equal(captured, 'callee');
        for (const text of [
            '<Arg name="x" type="number">text</Arg>',
            '<Arg name="x" type="view" default={args.x}><Text/></Arg>',
            '<Arg name="x" type="view" let:args="record"><Text/></Arg>',
        ])
            assert.throws(() => compile(source('<Component name="bad">' + text + '</Component>')));
        f.dispose();
    });
    await test('slot expansion permits nested collection bricks and rejects actual definition/closure cycles', async () => {
        const f = fixture();
        const expand = (text: string, vars: Record<string, unknown> = {}) => block(f, text, vars).html;
        const rows = [{ id: 'parent', items: [{ id: 'child', name: 'Nested' }] }];
        assert.equal(
            expand(
                '<collection items={host.rows}><template:item><collection items={row.items}><template:item><Text>{row.name}</Text></template:item></collection></template:item></collection>',
                { host: { rows } },
            ),
            '<span>Nested</span>',
        );
        f.install('<Component name="loop"><loop/></Component>');
        assert.match(
            expand('<loop/>'),
            /^<div class="component-error" role="alert">Test.component:1:\d+: Definition cycle: vault\/loop → vault\/loop<\/div>$/,
        );
        f.install(
            '<Component name="closure-loop"><Arg name="rows" type="list"/><Arg name="item" type="view" let:row="record"><collection items={args.rows} item={args.item}/></Arg><collection items={args.rows} item={args.item}/></Component>',
        );
        assert.match(
            expand('<closure-loop rows={host.rows}/>', { host: { rows } }),
            /component-error.*Closure invocation cycle/,
        );
        const def = compile(
            source(
                '<Component name="action-loop"><Arg name="activate" type="action"><Invoke action={args.activate}/></Arg></Component>',
            ),
        ).definitions[0];
        const bound = f.evaluator.definition({ ...def, id: 'vault/action-loop' }, {}, f.env, f.pass);
        await assert.rejects(
            () => f.evaluator.action((bound.env.vars.args as any).activate, {}, f.pass),
            /Closure invocation cycle/,
        );
        f.dispose();
    });
    await test('fm reads one host property per member; a missing property is null; fm is reserved', () => {
        const f = fixture();
        f.frontmatter['Host.md'] = { stage: 'seed', soil: { ph: 6 } };
        const text = (code: string) =>
            (f.evaluator.body(compile(source(`<Text>{${code}}</Text>`)).body, f.env, f.pass, 'root')[0] as any)
                .children[0].text;
        assert.equal(text('fm.stage'), 'seed');
        assert.equal(text('fm.soil.ph'), '6');
        assert.equal(text('fm.missing == null'), 'true');
        assert.throws(() => text('fm'), /fm is read by property/);
        assert.throws(() => text('fm.constructor'), /Prototype access/);
        for (const markup of [
            '<Let name="fm" value={1}/>',
            '<Each items={x} as="fm" key={fm}/>',
            '<Component name="c"><Arg name="v" type="view" let:fm="string"><Text/></Arg></Component>',
        ])
            assert.throws(() => compile(source(markup)), /reserved/);
        f.install(
            '<Component name="stage-label"><Text>{fm.stage}</Text></Component><Preset name="sprout" of="progress-bar" progress={fm.growth}/>',
        );
        assert.equal(html(view(f, 'stage-label')), '<span>seed</span>');
        f.frontmatter['Bed.md'] = { growth: 30 };
        assert.equal(html(view(f, 'sprout', {}, 'Bed.md')).match(/width: ([^"]+)/)![1], '30%');
        assert.equal(html(view(f, 'sprout', {}, 'Empty.md')).match(/width: ([^"]+)/)![1], '0%');
        f.dispose();
    });
    await test('when on a native tag or a call lowers to Choose and renders nothing while falsy', () => {
        const f = fixture();
        const guarded = compile(source('<html:p class="a" when={host.show}>a</html:p>')).body[0] as any;
        const chosen = compile(source('<Choose when={host.show}><html:p class="a">a</html:p></Choose>')).body[0] as any;
        const shape = (term: any) => [
            term.kind,
            term.when.kind,
            term.yes.map((t: any) => [t.kind, t.tag, Object.keys(t.props), t.children.length]),
            term.no,
        ];
        assert.deepEqual(shape(guarded), shape(chosen));
        const body = compile(
            source(
                '<html:p when={host.show}>a</html:p><Text when={!host.show}>b</Text><button when={host.show} label="Go"/>',
            ),
        ).body;
        const render = (show: boolean) =>
            f.evaluator.body(body, { ...f.env, vars: { host: { show } } }, f.pass, 'root') as any[];
        const shown = render(true);
        assert.equal(html(contents(shown)), '<p>a</p><button type="button">Go</button>');
        assert.equal(html(render(false)), '<span>b</span>');
        assert.equal(render(false).length, 1);
        assert.throws(() => compile(source('<Each items={x} as="row" key={row} when={true}/>')), /Unexpected when/);
        assert.throws(
            () => compile(source('<Component name="c"><Arg name="when" type="boolean"/></Component>')),
            /reserved/,
        );
        f.dispose();
    });
    await test('progress-bar draws its DOM: custom properties on the container, clamped fill width and label', () => {
        const f = fixture();
        assert.equal(
            html(view(f, 'progress-bar', { progress: 42.5 })),
            '<div class="progress-bar-container" style="--pb-height: 30px; --pb-bg-color: #363636; --pb-bar-color: var(--color-accent); --pb-text-color: white; --pb-border-radius: 5px">' +
                '<div class="progress-bar-fill" style="width: 42.5%"></div><div class="progress-bar-label"><span>42.5%</span></div></div>',
        );
        assert.equal(
            html(
                view(f, 'progress-bar', {
                    progress: 140,
                    height: 12,
                    borderRadius: 0,
                    barColor: 'red',
                    showLabel: false,
                }),
            ),
            '<div class="progress-bar-container" style="--pb-height: 12px; --pb-bg-color: #363636; --pb-bar-color: red; --pb-text-color: white; --pb-border-radius: 0px"><div class="progress-bar-fill" style="width: 100%"></div></div>',
        );
        assert.match(html(view(f, 'progress-bar', { progress: -5 })), /width: 0%.*<span>0%<\/span>/);
        assert.match(html(view(f, 'progress-bar', { progress: null })), /<span>0%<\/span>/);
        f.dispose();
    });
    await test('property-button draws its DOM and errors, and adds a value to its host note once', async () => {
        const f = fixture();
        f.frontmatter['Host.md'] = { sips: ['2031-02-01'] };
        const args = { property: 'sips', action: 'pushUnique', value: '2031-02-03', buttonText: 'Log sip' };
        const [container] = view(f, 'property-button', args);
        assert.equal(
            html([container]),
            '<div class="property-button-container"><button class="property-button" type="button" tabindex="0">Log sip</button></div>',
        );
        await f.evaluator.action(container.children[0].actions.mousedown, {}, f.pass);
        assert.deepEqual(f.locations.get('Host.md#sips')!.value, ['2031-02-01', '2031-02-03']);
        await f.evaluator.action(view(f, 'property-button', args)[0].children[0].actions.mousedown, {}, f.pass);
        assert.deepEqual(f.locations.get('Host.md#sips')!.value, ['2031-02-01', '2031-02-03']);
        const [counter] = view(f, 'property-button', { property: 'count', action: 'increment', increment: 2 });
        await f.evaluator.action(counter.children[0].actions.mousedown, {}, f.pass);
        assert.equal(f.locations.get('Host.md#count')!.value, 2);
        await assert.rejects(
            () => f.evaluator.action(counter.children[0].actions.mousedown, {}, f.pass),
            /Location changed/,
        );
        assert.equal(html(view(f, 'property-button', { property: '' })), "Error: 'property' argument is required");
        assert.equal(
            html(view(f, 'property-button', { property: 'sips', action: 'shout' })),
            "Error: Invalid action 'shout'. Valid actions: push, pushUnique, increment, set, toggle",
        );
        assert.equal(
            html(view(f, 'property-button', { property: 'sips', action: 'set' })),
            "Error: 'value' argument is required for action 'set'",
        );
        assert.equal(
            html(view(f, 'property-button', { property: 'flag', action: 'toggle' })),
            '<div class="property-button-container"><button class="property-button" type="button" tabindex="0">Add property</button></div>',
        );
        assert.throws(() => view(f, 'property-button'), /Missing argument property/);
        f.dispose();
    });
    await test('property-status renders every mode with its text, pluralisation and empty states', () => {
        const f = fixture();
        f.registry.functions.set(
            'obsidian/dateFormat',
            pure(['value', 'pattern'], ({ value, pattern }) => `${pattern}|${value}`),
        );
        f.frontmatter['Host.md'] = {
            sips: ['2031-02-01', '2031-02-03', '2031-01-30'],
            single: ['2031-02-03'],
            amounts: [1, '2.5', 'x'],
            words: ['x'],
            none: [],
            one: 'solo',
        };
        const noon = (day: string) => new Date(`${day}T12:00:00`).getTime();
        const status = (args: Record<string, unknown>) => html(view(f, 'property-status', args));
        const box = (inner: string) => `<div class="property-status-container">${inner}</div>`;
        assert.equal(
            status({ property: 'sips' }),
            box(
                `<div class="property-status-count">3 entries</div><div class="property-status-latest">Last updated MMM D, YYYY|${noon('2031-02-03')}</div>`,
            ),
        );
        assert.equal(
            status({ property: 'single', mode: 'count' }),
            box('<div class="property-status-count">1 entry</div>'),
        );
        assert.equal(
            status({ property: 'single', mode: 'count', countLabel: 'glasses' }),
            box('<div class="property-status-count">1 glass</div>'),
        );
        assert.equal(
            status({ property: 'single', mode: 'count', countLabel: 'glasses', singularLabel: 'cup' }),
            box('<div class="property-status-count">1 cup</div>'),
        );
        assert.equal(
            status({ property: 'sips', mode: 'oldest', latestLabel: 'First', dateFormat: 'D/M' }),
            box(`<div class="property-status-latest">First D/M|${noon('2031-01-30')}</div>`),
        );
        assert.equal(
            status({ property: 'words', mode: 'latest' }),
            box('<div class="property-status-latest">Last updated never</div>'),
        );
        assert.equal(status({ property: 'amounts', mode: 'sum' }), box('<div class="property-status-value">3.5</div>'));
        assert.equal(
            status({ property: 'amounts', mode: 'average' }),
            box('<div class="property-status-value">1.17</div>'),
        );
        assert.equal(
            status({ property: 'single', mode: 'average' }),
            box('<div class="property-status-value">2031</div>'),
        );
        assert.equal(
            status({ property: 'amounts', mode: 'value' }),
            box('<div class="property-status-value">1, 2.5, x</div>'),
        );
        assert.equal(status({ property: 'one', mode: 'value' }), box('<div class="property-status-value">solo</div>'));
        assert.equal(status({ property: 'none' }), box('<div class="property-status-empty">No data</div>'));
        assert.equal(
            status({ property: 'missing', emptyText: 'Nothing yet' }),
            box('<div class="property-status-empty">Nothing yet</div>'),
        );
        assert.equal(status({ property: 'sips', mode: '' }), box(''));
        assert.equal(
            status({ property: 'sips', mode: 'median' }),
            "Error: Invalid mode 'median'. Valid modes: count, latest, oldest, both, sum, average, value",
        );
        assert.equal(status({ property: '' }), "Error: 'property' argument is required");
        f.dispose();
    });
    await test('countdown draws its DOM and text: invalid, passed, days and time left', () => {
        const f = fixture(),
            second = 1000,
            minute = 60 * second,
            hour = 60 * minute,
            day = 24 * hour;
        f.registry.functions.set(
            'obsidian/timestamp',
            pure(['value'], ({ value }) => {
                const time = Date.parse(String(value));
                return Number.isNaN(time) ? null : time;
            }),
        );
        const target = Date.parse('2031-02-03');
        const at = (now: number, args: Record<string, unknown>) => {
            f.registry.resources.set('obsidian/clock', new Cell(now).read);
            return html(view(f, 'countdown', { date: '2031-02-03', ...args }));
        };
        assert.equal(
            at(target - 2 * day - 3 * hour - 4 * minute - 5 * second, { name: 'Harvest', showTime: true }),
            '<div class="countdown-container"><div class="countdown-name">Harvest</div><div class="countdown-time">2d 3h 4m 4s</div></div>',
        );
        assert.equal(
            at(target - 2 * day - minute, {}),
            '<div class="countdown-container"><div class="countdown-time">2 days</div></div>',
        );
        assert.equal(
            at(target - day, {}),
            '<div class="countdown-container"><div class="countdown-time">0 days</div></div>',
        );
        assert.equal(
            at(target - day - minute, {}),
            '<div class="countdown-container"><div class="countdown-time">1 day</div></div>',
        );
        assert.equal(
            at(target, { name: 'Harvest' }),
            '<div class="countdown-container"><div class="countdown-name">Harvest</div><div class="countdown-time countdown-passed">Event has passed</div></div>',
        );
        assert.equal(at(target, { date: 'someday' }), '<div class="countdown-error">Invalid date format</div>');
        assert.throws(() => view(f, 'countdown'), /Missing argument date/);
        f.dispose();
    });
    await test('a view Arg declares its slot parameters once; templates and plain children read them by name', () => {
        const f = fixture();
        f.install(
            '<Component name="rows"><Arg name="items" type="list"/><Arg name="content" type="view" let:row="record" let:index="number"/><Each items={args.items} as="item" key={index}><Slot name="content" row={item} index={index}/></Each></Component>',
        );
        assert.equal(
            block(f, '<rows items={host.items}><html:b>{index}:{row.name}</html:b></rows>', {
                host: { items: [{ name: 'a' }, { name: 'b' }] },
            }).html,
            '<b>0:a</b><b>1:b</b>',
        );
        assert.equal(
            block(
                f,
                '<rows items={host.items}><template:content><html:i>{row.name}</html:i></template:content></rows>',
                { host: { items: [{ name: 'c' }] } },
            ).html,
            '<i>c</i>',
        );
        assert.throws(
            () => compile(source('<rows><template:content let:row="record"/></rows>')),
            /declares them once on its Arg/,
        );
        assert.match(
            block(f, '<rows items={host.items}><html:b>{other}</html:b></rows>', { host: { items: [{}] } }).html,
            /component-error.*Unknown binding other/,
        );
        f.install(
            '<Component name="leaky"><Arg name="content" type="view" let:row="record"/><Slot name="content" row={host} extra={1}/></Component>',
        );
        assert.match(
            block(f, '<leaky><html:b/></leaky>').html,
            /component-error.*passes extra, which its Arg does not declare/,
        );
        assert.throws(
            () => compile(source('<Component name="c"><Arg name="n" type="number" let:row="record"/></Component>')),
            /Only view Args/,
        );
        f.dispose();
    });
    await test('a quoted value with brace parts is text, and null as a whole when any part is blank', () => {
        const f = fixture();
        const title = (markup: string, b: unknown) =>
            (
                f.evaluator.body(
                    compile(source(markup)).body,
                    { ...f.env, vars: { host: { a: 'Ann', b } } },
                    f.pass,
                    'root',
                )[0] as any
            ).props.title;
        for (const [b, expected] of [
            [0, 'by Ann (0)'],
            [false, 'by Ann (false)'],
            ['x', 'by Ann (x)'],
            [[1, 2], 'by Ann (1,2)'],
            [null, null],
            [undefined, null],
            ['', null],
            [NaN, null],
        ] as const)
            assert.equal(title('<html:p title="by {host.a} ({host.b})"/>', b), expected, String(b));
        assert.equal(title('<html:p title="{host.b}"/>', 5), '5');
        assert.equal(title('<html:p title={host.b}/>', 5), 5);
        assert.equal(title('<html:p title="&#123;host.b&#125; &amp; {"q" + "}"}"/>', 5), '{host.b} & q}');
        assert.equal(title('<html:p title="plain"/>', 5), 'plain');
        f.dispose();
    });
    await test('Host declares class, data and css values on the element a block or component renders into, and renders nothing', () => {
        const f = fixture();
        f.install(
            '<Component name="decorated"><Host class="outer {host.kind}" data-mode={host.mode}/><html:p>body</html:p></Component>',
        );
        assert.deepEqual(
            block(f, '<Host class="wide" css:--gap="4px"/><decorated/>', { host: { kind: 'tall', mode: 'dark' } }),
            { html: '<p>body</p>', host: ' class="wide" class="outer tall" data-mode="dark"' },
        );
        assert.throws(() => compile(source('<html:div><Host class="x"/></html:div>')), /Host decorates/);
        assert.throws(
            () => compile(source('<Host title="x"/>')),
            /Host sets class, data-\* and css: values, not title/,
        );
        assert.throws(() => compile(source('<Host class="x"></Host>')), /self-closing/);
        f.dispose();
    });
    await test('a Host binding claims what it sets, refuses a second claim and restores the element on release or null', () => {
        const el = element(['component'], { 'data-mode': 'light' }, { '--gap': '2px' }),
            first = new HostBinding(),
            second = new HostBinding();
        first.apply(el, { class: 'cards component', 'data-mode': 'dark' }, { '--gap': '4px', '--size': '1em' });
        assert.deepEqual(el.state(), {
            classes: ['component', 'cards'],
            attributes: { 'data-mode': 'dark' },
            styles: { '--gap': '4px', '--size': '1em' },
        });
        assert.throws(
            () => second.apply(el, { class: 'cards' }, {}),
            /Two Host declarations set the class cards of one element/,
        );
        second.apply(el, { class: 'rows' }, {});
        first.apply(el, { class: 'cards', 'data-mode': null }, { '--gap': null, '--size': '1em' });
        assert.deepEqual(el.state(), {
            classes: ['component', 'cards', 'rows'],
            attributes: { 'data-mode': 'light' },
            styles: { '--gap': '2px', '--size': '1em' },
        });
        first.release();
        assert.deepEqual(el.state(), {
            classes: ['component', 'rows'],
            attributes: { 'data-mode': 'light' },
            styles: { '--gap': '2px' },
        });
        second.apply(el, { class: 'rows cards' }, {});
        second.release();
        assert.deepEqual(el.state().classes, ['component']);
    });
    await test('empty="omit" leaves out an element when nothing inside it, the calls in it included, renders content', () => {
        const f = fixture();
        f.install(
            '<Component name="tag"><Arg name="text" type="string"/><html:i when={args.text != null}>{args.text}</html:i></Component><Preset name="hello" of="tag" text="hi"/>',
        );
        const html = (markup: string, text: unknown) => block(f, markup, { host: { text } }).html;
        assert.equal(html('<html:div class="w" empty="omit">{host.text}</html:div>', null), '');
        assert.equal(html('<html:div class="w" empty="omit">{host.text}</html:div>', 'x'), '<div class="w">x</div>');
        assert.equal(html('<html:div empty="omit"><html:p empty="omit">{host.text}</html:p></html:div>', ''), '');
        assert.equal(html('<html:div class="w" empty="omit"><tag text={host.text}/></html:div>', null), '');
        assert.equal(
            html('<html:div class="w" empty="omit"><tag text={host.text}/></html:div>', 'x'),
            '<div class="w"><i>x</i></div>',
        );
        assert.equal(html('<html:div empty="omit"><hello/></html:div>', null), '<div><i>hi</i></div>');
        assert.equal(html('<html:div class="w"/>', null), '<div class="w"></div>');
        assert.throws(() => compile(source('<html:div empty="yes"/>')), /empty takes "omit"/);
        assert.throws(
            () => compile(source('<Component name="c"><Arg name="t" type="string" empty="omit"/></Component>')),
            /Unexpected empty on Arg/,
        );
        f.dispose();
    });
    await test('On when leaves the event to its ancestors while falsy', () => {
        const f = fixture();
        const actions = (on: boolean) =>
            (
                f.evaluator.body(
                    compile(
                        source(
                            '<html:button><On event="click" when={host.on}><Invoke command="commit"/></On></html:button>',
                        ),
                    ).body,
                    { ...f.env, vars: { host: { on } } },
                    f.pass,
                    'root',
                )[0] as any
            ).actions;
        assert.deepEqual(Object.keys(actions(true)), ['click']);
        assert.deepEqual(Object.keys(actions(false)), []);
        f.dispose();
    });
    await test('standard list, text and style functions', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args);
        for (const rows of [
            [{ p: 1 }, { p: '3' }, { p: 2 }],
            [{ p: 'b' }, { p: 'c' }, { p: 'a' }],
            [{ p: 2 }, {}, { p: 5 }, { p: null }, { p: '' }],
            [{ p: 'x' }, { p: 4 }, { p: 'y' }, {}],
        ])
            assert.deepEqual(call('sortDescending', rows, 'p'), [...rows].sort(oldSort('p')));
        const rows = [{ p: 1 }, { p: 2 }];
        call('sortDescending', rows, 'p');
        assert.deepEqual(rows, [{ p: 1 }, { p: 2 }]);
        assert.deepEqual(call('take', [1, 2, 3], 2), [1, 2]);
        assert.deepEqual(call('take', [1], 5), [1]);
        for (const [value, expected] of [
            [null, null],
            [undefined, null],
            ['', null],
            [NaN, null],
            [0, '0'],
            [false, 'false'],
            ['x', 'x'],
            [[1, 2], '1,2'],
        ] as const)
            assert.equal(call('text', value), expected);
        for (const [part, whole, expected] of [
            [50, 200, 25],
            ['3', '4', 75],
            [null, 10, 0],
            [undefined, 10, null],
            ['x', 10, null],
            [5, 0, null],
            [5, null, null],
            [5, 'x', null],
            [5, -2, null],
        ] as const)
            assert.equal(call('percentOf', part, whole), expected, `${part}/${whole}`);
        assert.equal(call('classes', 'a', false, null, '', 'b'), 'a b');
        assert.equal(call('cssUrl', "app://x/it's\\a.png"), "url('app://x/it\\'s\\\\a.png')");
        assert.equal(call('cssUrl', null), null);
    });
    await test('obsidian image resolves link objects, URLs, wikilinks from the item path and vault paths', () => {
        const files = new Map(
            ['Art/Cover.png', 'Art/Other.png'].map(path => {
                const file = new TFile();
                file.path = path;
                return [path, file];
            }),
        );
        const asked: string[] = [];
        const app: any = {
            vault: {
                getAbstractFileByPath: (path: string) => files.get(path) ?? null,
                getResourcePath: (file: TFile) => `app://${file.path}`,
            },
            metadataCache: {
                getFirstLinkpathDest: (link: string, from: string) => {
                    asked.push(from);
                    return link === 'Cover' ? files.get('Art/Cover.png') : null;
                },
            },
        };
        const image = obsidianPackage(app, { key: () => '', open: () => {} }, untrusted).functions!.image;
        const url = (value: unknown, path = 'Books/A.md') => image.invoke({ value, sourcePath: path });
        assert.equal(url('https://example.org/a.png'), 'https://example.org/a.png');
        assert.equal(url('[[Cover]]'), 'app://Art/Cover.png');
        assert.equal(url('![[Cover|small]]'), 'app://Art/Cover.png');
        assert.equal(url(' Cover '), 'app://Art/Cover.png');
        assert.equal(url('Art/Other.png'), 'app://Art/Other.png');
        assert.equal(url({ path: 'Art/Other.png' }), 'app://Art/Other.png');
        assert.equal(url({ file: { path: 'Art/Cover.png' } }), 'app://Art/Cover.png');
        assert.equal(url(['[[Cover]]', 'x']), 'app://Art/Cover.png');
        for (const value of [null, '', '[[Missing]]', {}, { path: 'Art/None.png' }]) assert.equal(url(value), null);
        asked.length = 0;
        url('[[Cover]]', '');
        url('[[Cover]]');
        assert.deepEqual(asked, ['/', 'Books/A.md']);
    });
    await test('pill, meter and the card bricks emit their DOM, classes and attributes', async () => {
        const f = fixture(),
            opened: Record<string, unknown>[] = [];
        f.registry.commands.set('obsidian/open', args => {
            opened.push(args);
        });
        assert.equal(
            block(f, '<pill accent={true} class="x">7</pill><pill>a</pill>').html,
            '<span class="c-pill accent x">7</span><span class="c-pill">a</span>',
        );
        assert.equal(
            block(f, '<std:meter percent={33.5}/><std:meter percent={-3} class="m"/><std:meter/>').html,
            '<div class="c-meter" title="33.5%" style="--progress: 33.5%"></div><div class="c-meter m" title="0%" style="--progress: 0%"></div>',
        );
        const rows = [
            { path: 'Books/A.md', title: 'A', cover: 'app://a.png', sub: 'by X', detail: '1/2' },
            { path: '', title: 'B' },
        ];
        assert.equal(
            block(
                f,
                '<row-cards items={host.rows}><row-card path={row.path} title={row.title} cover={row.cover} subtitle={row.sub} detail={row.detail}/></row-cards>',
                { host: { rows } },
            ).html,
            '<div class="c-rows-container"><div class="c-row-card"><img class="c-row-cover" src="app://a.png" alt="A cover" width="56"><div class="c-row-details"><h2 class="c-row-title"><a class="internal-link" data-href="Books/A.md" href="Books/A.md">A</a></h2>' +
                '<h4 class="c-row-subtitle">by X</h4><p class="c-row-detail">1/2</p></div></div><hr class="c-row-separator"><div class="c-row-card"><div class="c-row-details"><h2 class="c-row-title"><a class="internal-link" data-href="" href="">B</a></h2></div></div></div>',
        );
        assert.equal(
            block(
                f,
                '<row-cards items={host.rows}><row-card title="x"/></row-cards><panel-cards items={host.rows}><panel-card/></panel-cards>',
                { host: { rows: [] } },
            ).html,
            '',
        );
        const panels = [
            {
                path: 'P/A.md',
                title: 'A',
                cover: "app://a'b.png",
                sub: 'S',
                text: 'D',
                foot: 'F',
                pct: 140,
                effort: '3d',
                rank: 2,
            },
            { path: 'P/B.md', title: 'B' },
        ];
        assert.equal(
            block(
                f,
                '<panel-cards items={host.rows}><panel-card path={row.path} title={row.title} cover={row.cover} subtitle={row.sub} description={row.text} footer={row.foot} meter={row.pct}>' +
                    '<template:badges><panel-badge name="effort" text={row.effort}/><panel-badge name="rank" text="{row.rank}"/></template:badges></panel-card></panel-cards>',
                { host: { rows: panels } },
            ).html,
            '<div class="c-panels-container"><div class="c-panel-card has-cover" style="background-image: url(\'app://a\\\'b.png\'); background-size: cover; background-position: center; background-repeat: no-repeat">' +
                '<div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="P/A.md">A</a></h2><div class="c-panel-badges">' +
                '<span class="c-pill c-panel-badge" data-badge="effort">3d</span><span class="c-pill c-panel-badge" data-badge="rank">2</span></div></div><p class="c-panel-subtitle">S</p><p class="c-panel-description">D</p></div>' +
                '<div class="c-panel-bottom"><div class="c-panel-progress"><div class="c-meter" title="100%" style="--progress: 100%"></div></div></div></div><div class="c-panel-card-footer">F</div></div>' +
                '<div class="c-panel-card"><div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="P/B.md">B</a></h2></div></div><div class="c-panel-bottom"></div></div></div></div>',
        );
        for (const card of ['row-card', 'panel-card']) {
            const [linked] = view(f, card, { path: 'Books/A.md' }),
                [unlinked] = view(f, card, {});
            assert.deepEqual(Object.keys(unlinked.actions), []);
            await f.evaluator.action(linked.actions.click, { ctrlKey: false, metaKey: false }, f.pass);
            await f.evaluator.action(linked.actions.click, { ctrlKey: false, metaKey: true }, f.pass);
            await f.evaluator.action(linked.actions.auxclick, { button: 2 }, f.pass);
            await f.evaluator.action(linked.actions.auxclick, { button: 1 }, f.pass);
            assert.deepEqual(opened.splice(0), [
                { path: 'Books/A.md', newTab: false },
                { path: 'Books/A.md', newTab: true },
                { path: 'Books/A.md', newTab: true },
            ]);
        }
        f.dispose();
    });
    await test('cards presets render their rows, missing values included', () => {
        const f = fixture();
        f.registry.functions.set(
            'obsidian/image',
            pure(['value', 'sourcePath'], ({ value }) => (value == null ? null : String(value))),
        );
        f.install(
            '<Component name="novel-rows">\n' +
                ' <Host class="novel-cards"/>\n' +
                ' <row-cards items={list(fm.novels)}>\n' +
                '  <row-card path={row.path}\n' +
                '   title={row.novelTitle}\n' +
                '   cover={obsidian:image(row.cover, row.path)}\n' +
                '   subtitle="by {row.writer}"\n' +
                '   detail="{row.read}/{row.pages} pages ({round(row.read / row.pages * 100)}%)"/>\n' +
                ' </row-cards>\n' +
                '</Component>\n' +
                '<Component name="bed-panels">\n' +
                ' <Host class="bed-cards"/>\n' +
                ' <panel-cards items={take(sortDescending(list(fm.beds), "rank"), 2)}>\n' +
                '  <panel-card path={row.path}\n' +
                '   title={row.name}\n' +
                '   cover={obsidian:image(row.cover, row.path)}\n' +
                '   subtitle={row.stage}\n' +
                '   description={row.notes}\n' +
                '   meter={row.done}>\n' +
                '   <template:badges>\n' +
                '    <panel-badge name="effort" text="{if(row.effort, ceil(row.effort * (100 - row.done) / 100) + \'d\', \'\')}"/>\n' +
                '    <panel-badge name="rank" text="{row.rank}"/>\n' +
                '   </template:badges>\n' +
                '  </panel-card>\n' +
                ' </panel-cards>\n' +
                '</Component>\n',
        );
        f.frontmatter['Host.md'] = {
            novels: [
                {
                    path: 'N/One.md',
                    name: 'One',
                    novelTitle: 'One',
                    writer: 'W',
                    pages: 200,
                    read: 50,
                    cover: 'https://img/one.png',
                },
                { path: 'N/Two.md', name: 'Two', novelTitle: 'Second', read: 10 },
            ],
            beds: [
                { name: 'Low', path: 'B/Low.md', rank: 1, done: 20, effort: 5, stage: 'seed' },
                { name: 'High', path: 'B/High.md', rank: 9, done: 50, effort: 4, notes: 'water' },
                { name: 'Mid', rank: '5', stage: '' },
            ],
        };
        assert.deepEqual(block(f, '<novel-rows/>'), {
            host: ' class="novel-cards"',
            html:
                '<div class="c-rows-container"><div class="c-row-card"><img class="c-row-cover" src="https://img/one.png" alt="One cover" width="56"><div class="c-row-details">' +
                '<h2 class="c-row-title"><a class="internal-link" data-href="N/One.md" href="N/One.md">One</a></h2><h4 class="c-row-subtitle">by W</h4><p class="c-row-detail">50/200 pages (25%)</p></div></div><hr class="c-row-separator">' +
                '<div class="c-row-card"><div class="c-row-details"><h2 class="c-row-title"><a class="internal-link" data-href="N/Two.md" href="N/Two.md">Second</a></h2></div></div></div>',
        });
        assert.deepEqual(block(f, '<bed-panels/>'), {
            host: ' class="bed-cards"',
            html:
                '<div class="c-panels-container">' +
                '<div class="c-panel-card"><div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="B/High.md">High</a></h2><div class="c-panel-badges">' +
                '<span class="c-pill c-panel-badge" data-badge="effort">2d</span><span class="c-pill c-panel-badge" data-badge="rank">9</span></div></div><p class="c-panel-description">water</p></div>' +
                '<div class="c-panel-bottom"><div class="c-panel-progress"><div class="c-meter" title="50%" style="--progress: 50%"></div></div></div></div></div>' +
                '<div class="c-panel-card"><div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="">Mid</a></h2><div class="c-panel-badges">' +
                '<span class="c-pill c-panel-badge" data-badge="rank">5</span></div></div></div><div class="c-panel-bottom"></div></div></div></div>',
        });
        assert.deepEqual(block(f, '<novel-rows/><bed-panels/>', { host: { path: 'Empty.md' } }), {
            host: ' class="novel-cards" class="bed-cards"',
            html: '',
        });
        f.dispose();
    });
    await test('a query row lists nothing up front and resolves each member when read: property, then Base value, formulas through a dotted member', () => {
        const f = fixture(),
            file = new TFile(),
            asked: string[] = [];
        file.path = 'Work/Plan.md';
        file.basename = 'Plan';
        file.stat = { ctime: 0, mtime: 42, size: 0 };
        let frontmatter: Record<string, unknown> = { rank: 3, blank: null, tags: ['area/maps'] };
        const base: Record<string, unknown> = {
            'formula.phase': { toString: () => 'active' },
            owner: { toString: () => 'crew' },
            'formula.gone': { toString: () => 'null' },
            rank: { toString: () => '9' },
        };
        const app: any = {
            metadataCache: { getFileCache: () => ({ frontmatter, tags: [{ tag: '#inline' }, { tag: '#area/maps' }] }) },
        };
        const row = noteRow(
            app,
            {
                file: file as any,
                value: id => {
                    asked.push(id);
                    return base[id] ?? null;
                },
            },
            new Set(),
        ) as any;
        assert.deepEqual(Object.keys(row), []);
        assert.deepEqual(asked, []);
        assert.deepEqual(
            [row.path, row.name, row.mtime, row.tags],
            ['Work/Plan.md', 'Plan', 42, ['area/maps', 'inline']],
        );
        assert.equal(row.rank, 3);
        assert.equal(row.blank, null);
        assert.deepEqual(asked, []);
        assert.equal(row.owner, 'crew');
        assert.equal(row.formula.phase, 'active');
        assert.equal(row.formula.gone, undefined);
        assert.equal(row.missing, undefined);
        assert.deepEqual(asked, ['owner', 'formula.phase', 'formula.gone', 'missing']);
        assert.equal(
            block(f, '<Text>{host.row.formula.phase} {host.row.rank} {host.row.name}</Text>', { host: { row } }).html,
            '<span>active 3 Plan</span>',
        );
        frontmatter = { owner: 'me' };
        assert.equal(row.owner, 'me');
        assert.equal(row.rank, '9');
        f.dispose();
    });
    await test('query rows sort newest first, then by the field, a dotted formula id and mtime included', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args);
        const notes = [
            { name: 'A', mtime: 5, fm: { rank: 2 }, base: { 'formula.score': '7' } },
            { name: 'B', mtime: 9, fm: { rank: 2 }, base: { 'formula.score': '10' } },
            { name: 'C', mtime: 1, fm: { rank: 'x' }, base: {} },
            { name: 'D', mtime: 7, fm: {}, base: { 'formula.score': 'y' } },
            { name: 'E', mtime: 3, fm: { rank: 4 }, base: { 'formula.score': '7' } },
        ];
        const read = new Set<string>(),
            rows = sampleRows(notes, { read });
        const value = (note: (typeof notes)[number], id: string) =>
            id === 'mtime'
                ? note.mtime
                : ((note.fm as Record<string, unknown>)[id] ?? (note.base as Record<string, unknown>)[id]);
        const old = (sortBy: string) =>
            [...notes]
                .sort((a, b) => b.mtime - a.mtime)
                .sort((a, b) => {
                    const av = value(a, sortBy),
                        bv = value(b, sortBy),
                        an = Number(av),
                        bn = Number(bv);
                    if (!isNaN(an) && !isNaN(bn)) return bn - an;
                    return String(bv ?? '').localeCompare(String(av ?? ''));
                })
                .map(note => note.name);
        for (const sortBy of ['rank', 'formula.score', 'mtime'])
            assert.deepEqual(
                (call('sortDescending', rows, sortBy, 'mtime') as any[]).map(row => row.name),
                old(sortBy),
                sortBy,
            );
        assert.deepEqual(
            (call('sortDescending', rows, 'mtime') as any[]).map(row => row.name),
            ['B', 'D', 'A', 'E', 'C'],
        );
    });
    await test('query rows keep exactly the members read from any of them, through the standard functions and a formula too, and read the same once revived', () => {
        const f = fixture(),
            call = (name: string, ...args: unknown[]) => f.registry.function(name, {}, 'vault')(args) as any[];
        const notes = [
            {
                name: 'Ash',
                mtime: 3,
                fm: { state: 'open', title: 'First', private: 'p' },
                base: { 'formula.rank': '2', owner: 'crew' },
            },
            {
                name: 'Birch',
                mtime: 9,
                fm: { state: 'done', tags: ['topic/wood'] },
                base: { 'formula.rank': '7', 'formula.unread': 'u' },
            },
            { name: 'Cedar', mtime: 5, fm: { state: 'open' }, base: { 'formula.rank': '2', owner: 'solo' } },
        ];
        const read = new Set<string>(),
            rows = sampleRows(notes, { read, folder: 'Wood/' });
        const kept = queryRows({} as any).kept as Plain<Record<string, unknown>[]>;
        assert.deepEqual(kept.plain(rows), [{}, {}, {}]);
        const names = (list: any[]) => list.map(row => row.name);
        const views = (list: any[]) => [
            names(call('sortDescending', list, 'formula.rank', 'mtime')),
            names(call('where', list, 'state', 'open')),
            call('distinct', list, 'owner'),
            names(call('search', list, 'fir', 'title')),
            list[0].formula.rank,
        ];
        const live = views(rows);
        assert.deepEqual(live, [['Birch', 'Cedar', 'Ash'], ['Ash', 'Cedar'], ['crew', 'solo'], ['Ash'], '2']);
        const plain = kept.plain(rows);
        assert.deepEqual(plain, [
            { name: 'Ash', mtime: 3, state: 'open', title: 'First', owner: 'crew', formula: { rank: '2' } },
            { name: 'Birch', mtime: 9, state: 'done', formula: { rank: '7' } },
            { name: 'Cedar', mtime: 5, state: 'open', owner: 'solo', formula: { rank: '2' } },
        ]);
        const revived = kept.revive(JSON.parse(JSON.stringify(plain)));
        assert.deepEqual(views(revived), live);
        assert.equal(
            block(f, '<Text>{host.row.formula.rank} {host.row.title} {host.row.private}</Text>', {
                host: { row: revived[0] },
            }).html,
            '<span>2 First </span>',
        );
        assert.throws(() => kept.plain(plain), /Only a query row/);
        f.dispose();
    });
    await test('status selection and the text filter read rows: every comma-separated term must match a searched field', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args) as any;
        const rows = [
            { name: 'Alpha', state: 'open', tags: ['topic/maps'] },
            { name: 'Beta', state: 'done', tags: ['topic/boats', 'kind/plan'] },
            { name: 'Gamma', state: 'open', tags: [] },
            { name: 'Delta', state: null, tags: [] },
            { name: 'Eps', state: '', tags: ['Maps'] },
        ];
        assert.deepEqual(call('distinct', rows, 'state'), ['open', 'done']);
        assert.deepEqual(
            call('where', rows, 'state', 'open').map((row: any) => row.name),
            ['Alpha', 'Gamma'],
        );
        assert.equal(call('includes', ['open', 'done'], 'done'), true);
        assert.equal(call('includes', ['open'], 'all'), false);
        assert.deepEqual(call('append', ['open'], 'all'), ['open', 'all']);
        assert.equal(call('capitalize', 'open'), 'Open');
        assert.equal(call('capitalize', ''), '');
        const found: [string, string[], string[]][] = [
            ['', ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps'], ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps']],
            [' , ', ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps'], ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps']],
            ['a', ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps'], ['Alpha', 'Beta', 'Gamma', 'Delta']],
            ['AL', ['Alpha'], ['Alpha']],
            ['maps', ['Alpha', 'Eps'], []],
            ['ta, maps', [], []],
            ['a,  boats ', ['Beta'], []],
            ['zzz', [], []],
            ['a,b', ['Beta'], ['Beta']],
            ['topic/', ['Alpha', 'Beta'], []],
        ];
        for (const [filter, withTags, withoutTags] of found) {
            assert.deepEqual(
                call('search', rows, filter, 'name tags').map((row: any) => row.name),
                withTags,
                `${filter} with tags`,
            );
            assert.deepEqual(
                call('search', rows, filter, 'name').map((row: any) => row.name),
                withoutTags,
                `${filter} without tags`,
            );
        }
        assert.deepEqual(call('search', rows, null, 'name').length, 5);
        assert.deepEqual(call('search', [{ title: null, name: 'N' }], 'n', 'title name').length, 1);
    });
    await test('tags hide by prefix and render as tag pills', () => {
        const f = fixture(),
            registry = f.registry;
        assert.deepEqual(
            registry.function(
                'withoutPrefixes',
                {},
                'vault',
            )([['kind/plan', 'kinder', 'topic/maps', 'x'], ' kind/, x ,']),
            ['kinder', 'topic/maps'],
        );
        assert.deepEqual(registry.function('withoutPrefixes', {}, 'vault')([['a'], '']), ['a']);
        assert.equal(
            block(f, '<tags of={host.tags} hide="kind/"/>', { host: { tags: ['kind/plan', 'topic/maps', 'solo'] } })
                .html,
            '<span class="c-pill c-tag" data-tag="topic/maps">maps</span><span class="c-pill c-tag" data-tag="solo">solo</span>',
        );
        const card = (tags: string[]) =>
            block(f, '<panel-card path="P/A.md"><template:tags><tags of={host.tags}/></template:tags></panel-card>', {
                host: { tags },
            }).html;
        assert.equal(
            card(['a/b']),
            '<div class="c-panel-card"><div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="P/A.md">A</a></h2></div></div>' +
                '<div class="c-panel-bottom"><div class="c-panel-tags"><span class="c-pill c-tag" data-tag="a/b">b</span></div></div></div></div>',
        );
        assert(!card([]).includes('c-panel-tags'));
        f.dispose();
    });
    await test('a quiet commit writes once, after the last write to one place goes quiet; another place keeps its own clock', async () => {
        const written: unknown[] = [],
            wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        const place = (cell: Cell<unknown>) => {
            const location = {
                read: cell.read,
                commit: (revision: number, patch: Patch) => {
                    written.push(patch.value);
                    return cell.commit(revision, patch);
                },
            };
            return () => ({ location, revision: cell.revision, value: cell.value });
        };
        const a = new Cell<unknown>(''),
            b = new Cell<unknown>(''),
            atA = place(a),
            atB = place(b),
            context = { event: {} };
        const first = commit({ location: atA(), operation: 'set', value: 'x', quiet: 40 }, context);
        await wait(25);
        const second = commit({ location: atA(), operation: 'set', value: 'xy', quiet: 40 }, context);
        const other = commit({ location: atB(), operation: 'set', value: 'z', quiet: 40 }, context);
        await wait(25);
        assert.deepEqual(written, []);
        assert.deepEqual(await Promise.all([first, second, other]), [1, 1, 1]);
        assert.deepEqual(written, ['xy', 'z']);
        assert.deepEqual([a.value, b.value], ['xy', 'z']);
        assert.equal(await commit({ location: atA(), operation: 'set', value: 'now' }, context), 2);
        assert.deepEqual(written, ['xy', 'z', 'now']);
        assert.throws(
            () => commit({ location: atA(), operation: 'set', value: 'x', quiet: -1 }, context),
            /quiet requires a duration/,
        );
    });
    await test('the filter bar narrows by status and every comma-separated term, keeps both controls across passes and remembers the text after a quiet spell', async () => {
        const f = fixture(),
            rows = new Cell<unknown[]>([
                { path: 'P/Alpha.md', name: 'Alpha', state: 'open', tags: ['topic/maps', 'kind/plan'] },
                { path: 'P/Beta.md', name: 'Beta', state: 'done', tags: ['topic/boats'] },
                { path: 'P/Gamma.md', name: 'Gamma', state: 'open', tags: [] },
            ]);
        f.registry.resources.set('vault/rows', rows.read);
        f.frontmatter['Host.md'] = { remembered: 'a' };
        const { el } = mounted(
            f,
            '<Read name="rows" from="rows"/><filter-bar items={rows} status="state" selected="open" search="name tags" remember="remembered">' +
                '<panel-cards items={items} empty="Nothing found"><panel-card path={row.path} title={row.name}><template:tags><tags of={row.tags} hide="kind"/></template:tags></panel-card></panel-cards></filter-bar>',
        );
        await settle();
        const card = (name: string, tags = '') =>
            `<div class="c-panel-card"><div class="c-panel-content"><div class="c-panel-main"><div class="c-panel-header"><h2 class="c-panel-title"><a class="internal-link" href="P/${name}.md">${name}</a></h2></div></div>` +
            `<div class="c-panel-bottom">${tags}</div></div></div>`;
        const maps = '<div class="c-panel-tags"><span class="c-pill c-tag" data-tag="topic/maps">maps</span></div>';
        const options = (selected: string) =>
            ['open', 'done', 'all']
                .map(
                    value =>
                        `<option value="${value}"${value === selected ? ' selected=""' : ''}>${value[0].toUpperCase()}${value.slice(1)}</option>`,
                )
                .join('');
        const controls = (selected: string) =>
            '<div class="c-cards-controls"><input class="c-cards-filter" type="text" placeholder="Filter by name or tags" value="a"></input>' +
            `<select class="c-cards-status">${options(selected)}</select></div>`;
        assert.equal(
            el.innerHTML,
            `<div class="c-cards-wrapper">${controls('open')}<div class="c-panels-container">${card('Alpha', maps)}${card('Gamma')}</div></div>`,
        );
        const [input] = el.elements().filter(node => node.localName === 'input') as any[],
            [select] = el.elements().filter(node => node.localName === 'select') as any[];
        input.value = 'al, maps';
        input.dispatch('input');
        await settle();
        assert.equal(
            el.innerHTML,
            `<div class="c-cards-wrapper">${controls('open')}<div class="c-panels-container">${card('Alpha', maps)}</div></div>`,
        );
        select.value = 'all';
        select.dispatch('change');
        input.value = 'b';
        input.dispatch('input');
        await settle();
        assert.equal(
            el.innerHTML,
            `<div class="c-cards-wrapper">${controls('all')}<div class="c-panels-container">${card('Beta', '<div class="c-panel-tags"><span class="c-pill c-tag" data-tag="topic/boats">boats</span></div>')}</div></div>`,
        );
        rows.set([...rows.value, { path: 'P/Bravo.md', name: 'Bravo', state: 'done', tags: [] }]);
        await settle();
        assert.equal(input.value, 'b');
        assert(el.innerHTML.includes(card('Bravo')) && el.innerHTML.includes(options('all')));
        input.value = 'zzz';
        input.dispatch('input');
        await settle();
        assert.equal(
            el.innerHTML,
            `<div class="c-cards-wrapper">${controls('all')}<div class="c-panels-container"><div class="c-cards-empty">Nothing found</div></div></div>`,
        );
        assert.equal(f.locations.get('Host.md#remembered')!.value, 'a');
        await new Promise(resolve => setTimeout(resolve, 550));
        assert.equal(f.locations.get('Host.md#remembered')!.value, 'zzz');
        f.dispose();
    });
    await test('the filter bar renders nothing over no rows, and selects all when the default status is absent', async () => {
        const f = fixture();
        f.registry.resources.set('vault/rows', new Cell<unknown[]>([]).read);
        assert.equal(
            mounted(
                f,
                '<Read name="rows" from="rows"/><filter-bar items={rows} remember="r"><panel-cards items={items} empty="Nothing found"><panel-card/></panel-cards></filter-bar>',
            ).el.innerHTML,
            '',
        );
        await settle();
        f.registry.resources.set('vault/few', new Cell<unknown[]>([{ path: 'A.md', state: 'open' }]).read);
        const { el } = mounted(
            f,
            '<Read name="rows" from="few"/><filter-bar items={rows} status="state" selected="closed" remember="r"><panel-cards items={items}><panel-card path={row.path}/></panel-cards></filter-bar>',
        );
        await settle();
        assert(
            el.innerHTML.includes('<option value="all" selected="">All</option>') && el.innerHTML.includes('>A</a>'),
        );
        f.dispose();
    });
    await test('without a property to remember it in, the filter bar keeps its text in memory, searches name, title and tags, and the cards say when nothing matches', async () => {
        const f = fixture();
        f.registry.resources.set(
            'vault/rows',
            new Cell<unknown[]>([
                { path: 'P/Alpha.md', name: 'Alpha', title: 'The first', tags: ['topic/maps'] },
                { path: 'P/Beta.md', name: 'Beta', tags: [] },
            ]).read,
        );
        const cards = (variant: string, card: string) =>
            `<Read name="rows" from="rows"/><filter-bar items={rows}><${variant} items={items} empty="Nothing found"><${card} path={row.path} title={row.name}/></${variant}></filter-bar>`;
        for (const [variant, card, container] of [
            ['row-cards', 'row-card', 'c-rows-container'],
            ['tile-cards', 'tile-card', 'shelf-row'],
        ]) {
            const { el } = mounted(f, cards(variant, card));
            await settle();
            const [input] = el.elements().filter(node => node.localName === 'input') as any[];
            const titles = () =>
                byClass(el, card === 'row-card' ? 'c-row-title' : 'shelf-card-title').map(node =>
                    node.innerHTML.replace(/<[^>]+>/g, ''),
                );
            const typed = async (value: string) => {
                input.value = value;
                input.dispatch('input');
                await settle();
                return titles();
            };
            assert.deepEqual(
                [await typed('alp'), await typed('first'), await typed('maps'), await typed('b')],
                [['Alpha'], ['Alpha'], ['Alpha'], ['Beta']],
            );
            await typed('zzz');
            assert.deepEqual(
                byClass(el, container).map(node => node.innerHTML),
                ['<div class="c-cards-empty">Nothing found</div>'],
            );
            assert.equal(input.value, 'zzz');
        }
        await new Promise(resolve => setTimeout(resolve, 550));
        assert.deepEqual([...f.locations.keys()], []);
        f.dispose();
    });
    await test('a block with nested calls is one mount, rendered in one pass', async () => {
        const f = fixture();
        f.install(
            '<Component name="framed"><Arg name="content" type="view"/><html:section><Slot name="content"/></html:section></Component>',
        );
        f.registry.resources.set('vault/rows', new Cell([{ id: 'a' }, { id: 'b' }]).read);
        const { el, doc, renderer } = mounted(
            f,
            '<Read name="rows" from="rows"/><framed><collection items={rows}><template:item><framed><button label={row.id}/></framed></template:item></collection></framed>',
        );
        await settle();
        assert.equal(
            el.innerHTML,
            '<section><section><button type="button">a</button></section><section><button type="button">b</button></section></section>',
        );
        assert.equal(doc.observers, 1);
        assert.deepEqual(renderer.mount.stats, { passes: 1, commits: 1, failures: 0 });
        f.dispose();
    });
    await test('a pending read inside one call renders nothing there and leaves its sibling rendered until its content arrives', async () => {
        const f = fixture();
        let arrive!: (text: string) => void;
        f.registry.resources.set('vault/later', {
            key: () => '',
            open: (_input, sink) => {
                arrive = text => sink.ready(text);
            },
        });
        f.install('<Component name="late"><Read name="text" from="later"/><html:b>{text}</html:b></Component>');
        const { el } = mounted(f, '<late/><button label="Go"/>');
        await settle();
        assert.equal(el.innerHTML, '<button type="button">Go</button>');
        arrive('here');
        await settle();
        assert.equal(el.innerHTML, '<b>here</b><button type="button">Go</button>');
        f.dispose();
    });
    await test('a failing callee is contained at its call and points at the call', async () => {
        const f = fixture();
        f.install(
            '<Component name="needy"><Arg name="x" type="string" required={true}/><html:b>{args.x}</html:b></Component>',
        );
        const { el } = mounted(f, '<button label="Go"/>\n<html:p><needy/><needy x="ok"/></html:p>');
        await settle();
        assert.equal(
            el.innerHTML,
            '<button type="button">Go</button><p><div class="component-error" role="alert">Test.component:2:9: Missing argument x on vault/needy</div><b>ok</b></p>',
        );
        f.dispose();
    });
    await test('two instances of one component keep separate state, and state survives re-evaluation', async () => {
        const f = fixture(),
            tick = new Cell(0);
        f.registry.resources.set('vault/tick', tick.read);
        f.install(
            '<Component name="counter"><State name="n" initial={0}><button label="{n}"><On event="activate"><Invoke command="commit" location={state.n} operation="increment" value={1}/></On></button></State></Component>',
        );
        const { el, renderer } = mounted(f, '<Read name="t" from="tick"/><Text>{t}</Text><counter/><counter/>');
        await settle();
        el.elements()
            .filter(node => node.localName === 'button')[0]
            .dispatch('click');
        await settle();
        assert.equal(el.innerHTML, '<span>0</span><button type="button">1</button><button type="button">0</button>');
        tick.set(1);
        await settle();
        assert.equal(el.innerHTML, '<span>1</span><button type="button">1</button><button type="button">0</button>');
        assert.equal(renderer.mount.stats.passes, 3);
        f.dispose();
    });
    await test('redefining a component re-evaluates the blocks that call it, through presets too', async () => {
        const f = fixture();
        f.install('<Component name="greeting"><html:b>hello</html:b></Component><Preset name="hi" of="greeting"/>');
        const { el } = mounted(f, '<html:p><greeting/><hi/></html:p>');
        await settle();
        assert.equal(el.innerHTML, '<p><b>hello</b><b>hello</b></p>');
        f.install('<Component name="greeting"><html:i>again</html:i></Component>');
        await settle();
        assert.equal(el.innerHTML, '<p><i>again</i><i>again</i></p>');
        f.dispose();
    });
    await test('a failed action shows one error line after the block content', async () => {
        const f = fixture();
        f.registry.commands.set('vault/fail', () => {
            throw new Error('Nope');
        });
        const { el } = mounted(
            f,
            '<button label="A"><On event="activate"><Invoke command="fail"/></On></button><button label="B"/>',
        );
        await settle();
        el.elements()[0].dispatch('click');
        await settle();
        assert.equal(
            el.innerHTML,
            '<button type="button">A</button><button type="button">B</button><div role="alert" class="component-error">Nope</div>',
        );
        f.dispose();
    });
    await test('State bound to a Location reads its value, gives it the initial value once while it is empty, yields to a write that lands first, and writes through its handle', async () => {
        const f = fixture();
        f.frontmatter['Kept.md'] = { choice: 'kept' };
        const markup = (path: string) =>
            `<Read name="home" from="obsidian/propertyLocation" path="${path}" property="choice"/>` +
            '<State name="choice" in={home} initial="first"><html:output>{choice}</html:output><button label="Next"><On event="activate"><Invoke command="commit" location={state.choice} operation="set" value="second"/></On></button></State>';
        const { el } = mounted(f, markup('Host.md'));
        assert.equal(el.innerHTML, '');
        await settle();
        const home = f.locations.get('Host.md#choice')!;
        assert.deepEqual([home.value, home.revision], ['first', 1]);
        assert.equal(el.innerHTML, '<output>first</output><button type="button">Next</button>');
        el.elements()
            .find(node => node.localName === 'button')!
            .dispatch('click');
        await settle();
        assert.deepEqual(
            [home.value, home.revision, el.innerHTML],
            ['second', 2, '<output>second</output><button type="button">Next</button>'],
        );
        home.set('');
        await settle();
        assert.deepEqual(
            [home.value, home.revision, el.innerHTML],
            ['', 3, '<output>first</output><button type="button">Next</button>'],
        );
        const kept = mounted(f, markup('Kept.md'));
        await settle();
        assert.deepEqual(
            [f.locations.get('Kept.md#choice')!.revision, kept.el.innerHTML],
            [0, '<output>kept</output><button type="button">Next</button>'],
        );
        const unseeded = mounted(
            f,
            '<Read name="home" from="obsidian/propertyLocation" path="Bare.md" property="choice"/><State name="choice" in={home}><html:output>{choice ?? "none"}</html:output></State>',
        );
        await settle();
        assert.deepEqual(
            [f.locations.get('Bare.md#choice')!.revision, unseeded.el.innerHTML],
            [0, '<output>none</output>'],
        );
        const raced = new Cell<unknown>(null),
            slow = {
                read: raced.read,
                commit: async (expected: number, patch: Patch) => {
                    await settle();
                    return raced.commit(expected, patch);
                },
            };
        f.registry.resources.set('vault/raced', {
            key: () => '',
            open: (_input, sink, lifetime) =>
                raced.read.open(
                    undefined,
                    {
                        ready: () => sink.ready({ location: slow, revision: raced.revision, value: raced.value }),
                        pending: () => {},
                        fail: () => {},
                    },
                    lifetime,
                ),
        });
        const race = (initial: string) =>
            mounted(
                f,
                `<Read name="home" from="raced"/><State name="choice" in={home} initial="${initial}"><html:i>{choice}</html:i></State>`,
            );
        const [one, two] = [race('one'), race('two')];
        await settle();
        await settle();
        assert.deepEqual(
            [raced.value, raced.revision, one.el.innerHTML, two.el.innerHTML],
            ['one', 1, '<i>one</i>', '<i>one</i>'],
        );
        assert.throws(() => compile(source('<State name="choice"><html:b/></State>')), /Missing initial/);
        const plain = mounted(f, '<State name="choice" in={"text"} initial="x"><html:b>{choice}</html:b></State>');
        await settle();
        assert.match(plain.el.innerHTML, /State in requires a Location handle/);
        f.dispose();
    });
    await test('a pick is the same item for the same text and list, spread over the list, and nothing from an empty list', () => {
        const items = ['a', 'b', 'c', 'd', 'e'];
        assert.equal(picked(items, 'Days/One.md'), picked([...items], 'Days/One.md'));
        assert.equal(
            new Set(Array.from({ length: 40 }, (_, day) => picked(items, `Days/${day}.md`))).size,
            items.length,
        );
        assert.equal(values.pick.invoke({ items: [], seed: 'x' }), null);
        assert.deepEqual([values.at.invoke({ items, index: '2' }), values.at.invoke({ items, index: 9 })], ['c', null]);
        assert.deepEqual(
            values.matching.invoke({
                items: [{ e: 'PNG' }, { e: 'md' }, { e: 'xmp4' }],
                field: 'e',
                pattern: '(png|mp4)$',
            }),
            [{ e: 'PNG' }, { e: 'xmp4' }],
        );
    });
    await test('media picks a file of the folder from the note path, stores it once in its property, and draws it with its measured box', async () => {
        const f = fixture(),
            paths = pictures(f, 'Pictures', ['a.png', 'b.mp4', 'c.jpg', 'notes.md', 'd.gif']).filter(
                path => !path.endsWith('.md'),
            );
        const chosen = picked(paths),
            drawn = `<div class="media-container">${pictureHtml(chosen, chosen.endsWith('.mp4') ? 'video' : 'img')}</div>`;
        const { el } = mounted(f, '<media folder="Pictures"/>');
        await settle();
        const stored = f.locations.get('Host.md#mediaPath')!;
        assert.deepEqual([stored.value, stored.revision, el.innerHTML], [`[[${chosen}]]`, 1, drawn]);
        const again = mounted(f, '<media folder="Pictures"/>');
        await settle();
        assert.deepEqual([stored.revision, again.el.innerHTML], [1, drawn]);
        f.dispose();
    });
    await test('media keeps a stored pick without writing, offers the files in a selector that stores a new pick, and shows its errors', async () => {
        const f = fixture(),
            paths = pictures(f, 'Pictures', ['a.png', 'b.mp4', 'c.jpg']);
        f.frontmatter['Host.md'] = { mediaPath: '[[Pictures/b.mp4]]' };
        const { el } = mounted(f, '<media folder="Pictures" interactive={true} centered={true}/>');
        await settle();
        const stored = f.locations.get('Host.md#mediaPath')!;
        assert.equal(stored.revision, 0);
        const options =
            '<option value="0">a</option><option value="1" selected="">b</option><option value="2">c</option>';
        assert.equal(
            el.innerHTML,
            `<select class="media-selector">${options}</select><div class="media-container media-centered">${pictureHtml('Pictures/b.mp4', 'video')}</div>`,
        );
        assert.equal(el.getAttribute('class'), 'media-centered');
        const select = el.elements().find(node => node.localName === 'select')! as any;
        select.value = '2';
        select.dispatch('change');
        await settle();
        assert.deepEqual([stored.value, stored.revision], ['[[Pictures/c.jpg]]', 1]);
        assert.match(
            el.innerHTML,
            new RegExp(
                `<div class="media-container media-centered">${pictureHtml('Pictures/c.jpg').replace(/[()]/g, '\\$&')}</div>$`,
            ),
        );
        const fresh = fixture();
        pictures(fresh, 'Pictures', ['a.png', 'b.mp4', 'c.jpg']);
        const quiet = mounted(fresh, '<media folder="Pictures" interactive={true}/>');
        await settle();
        assert.equal(fresh.locations.get('Host.md#mediaPath')!.revision, 0);
        assert.match(quiet.el.innerHTML, new RegExp(`<option value="${paths.indexOf(picked(paths))}" selected="">`));
        const unwritten = mounted(fresh, '<media folder="Pictures" writeFM={false}/>');
        await settle();
        assert.equal(
            unwritten.el.innerHTML,
            `<div class="media-container">${pictureHtml(picked(paths), picked(paths).endsWith('.mp4') ? 'video' : 'img')}</div>`,
        );
        const one = mounted(fresh, '<media folder="Pictures/c.jpg"/>');
        await settle();
        assert.equal(one.el.innerHTML, `<div class="media-container">${pictureHtml('Pictures/c.jpg')}</div>`);
        pictures(fresh, 'Empty', ['notes.md']);
        const none = mounted(fresh, '<media folder="Empty"/>'),
            missing = mounted(fresh, '<media folder="Nowhere"/>'),
            text = mounted(fresh, '<media folder="Empty/notes.md"/>');
        await settle();
        assert.deepEqual(
            [none.el.innerHTML, missing.el.innerHTML, text.el.innerHTML],
            [
                'No media found in Empty',
                'Folder or file not found: Nowhere',
                'Folder or file not found: Empty/notes.md',
            ],
        );
        f.dispose();
        fresh.dispose();
    });
    await test('list functions join lists, label records, fill templates, and read entered numbers', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args) as any;
        assert.deepEqual(call('concat', [1, 2], [], [[3]], [4]), [1, 2, [3], 4]);
        assert.deepEqual(call('concat'), []);
        assert.throws(() => call('concat', [1], 'x'), /Expected a list/);
        const plain = [{ name: 'Oak', kind: 'tree' }, { name: 'Fern' }],
            labelled = call('labelled', plain, 'kind', 'plant');
        assert.deepEqual(
            labelled.map((row: any) => [row.name, row.kind]),
            [
                ['Oak', 'plant'],
                ['Fern', 'plant'],
            ],
        );
        assert.deepEqual(plain, [{ name: 'Oak', kind: 'tree' }, { name: 'Fern' }]);
        assert.throws(() => call('labelled', [1], 'kind', 'x'), /Expected records/);
        assert.equal(call('fill', 'Dune', ' - ', null, ' (', 12, '/', undefined, ')'), 'Dune -  (12/)');
        assert.equal(call('fill', NaN, '', false, 0), 'false0');
        assert.equal(call('fill'), '');
        assert.equal(call('trim', '  a b  '), 'a b');
        assert.equal(call('trim', null), '');
        for (const [text, value] of [
            ['42', 42],
            [' -3.5 ', -3.5],
            ['007', 7],
            ['1e3', '1e3'],
            ['12 pages', '12 pages'],
            ['  x ', 'x'],
            ['', ''],
            ['.5', '.5'],
        ] as const)
            assert.strictEqual(call('parsed', text), value, String(text));
    });
    await test('a labelled query row stays lazy: its members resolve on read, are kept in its plain form, and sort by mtime', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args) as any[];
        const asked: string[] = [],
            notes = [
                { name: 'Ash', mtime: 4, fm: { height: 9 } },
                { name: 'Birch', mtime: 8, fm: { height: 3, girth: 1 } },
                { name: 'Cedar', mtime: 6, fm: {} },
            ];
        const read = new Set<string>(),
            rows = sampleRows(notes, { read, folder: 'Wood/', observed: name => asked.push(name) });
        const [first, second] = [
            call('labelled', rows.slice(0, 2), 'grove', 0),
            call('labelled', rows.slice(2), 'grove', 1),
        ];
        assert.deepEqual([asked, [...read]], [[], []]);
        const joined = call('sortDescending', call('concat', first, second), 'mtime');
        assert.deepEqual(
            joined.map(row => [row.name, row.grove, row.height]),
            [
                ['Birch', 0, 3],
                ['Cedar', 1, undefined],
                ['Ash', 0, 9],
            ],
        );
        assert.deepEqual([...read].sort(), ['height', 'mtime', 'name']);
        const kept = queryRows({} as any).kept as Plain<Record<string, unknown>[]>,
            plain = kept.plain(rows);
        assert.deepEqual(plain, [
            { name: 'Ash', mtime: 4, height: 9 },
            { name: 'Birch', mtime: 8, height: 3 },
            { name: 'Cedar', mtime: 6 },
        ]);
        const revived = call('labelled', kept.revive(JSON.parse(JSON.stringify(plain))), 'grove', 2);
        assert.deepEqual(
            call('sortDescending', revived, 'mtime').map(row => [row.name, row.grove, row.height]),
            [
                ['Birch', 2, 3],
                ['Cedar', 2, undefined],
                ['Ash', 2, 9],
            ],
        );
    });
    await test('icon places the node the host makes right in the element it is called in, makes it again only when its name changes, and nothing for an unknown name', async () => {
        const f = fixture(),
            { doc } = blockElement(),
            made: string[] = [],
            name = new Cell('star'),
            tick = new Cell(0);
        installPackage(
            f.registry,
            {
                namespace: 'obsidian',
                sources: [],
                elements: {
                    icon: {
                        args: { name: { type: 'string', required: true, params: {} } },
                        make: props => {
                            made.push(String(props.name));
                            if (props.name === 'missing') return { node: null };
                            const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
                            svg.setAttribute('class', `svg-icon lucide-${props.name}`);
                            return { node: svg as unknown as Node };
                        },
                    },
                },
            },
            () => () => {},
        );
        f.registry.resources.set('vault/name', name.read);
        f.registry.resources.set('vault/tick', tick.read);
        const { el } = mounted(
            f,
            '<Read name="name" from="name"/><Read name="t" from="tick"/><html:button>{t}<obsidian:icon name={name}/></html:button><html:i><obsidian:icon name="missing"/></html:i>',
        );
        await settle();
        assert.equal(el.innerHTML, '<button>0<svg class="svg-icon lucide-star"></svg></button><i></i>');
        const svg = el.elements()[1];
        tick.set(1);
        await settle();
        assert.equal(el.elements()[1], svg);
        assert.deepEqual(made, ['star', 'missing']);
        name.set('moon');
        await settle();
        assert.equal(el.innerHTML, '<button>1<svg class="svg-icon lucide-moon"></svg></button><i></i>');
        assert.deepEqual(made, ['star', 'missing', 'moon']);
        f.dispose();
    });
    await test('icon-button draws its button and runs its action on click without letting the click reach the card under it', async () => {
        const f = fixture(),
            { doc } = blockElement(),
            runs: unknown[] = [];
        installPackage(
            f.registry,
            {
                namespace: 'obsidian',
                sources: [],
                elements: {
                    icon: iconElement(doc),
                },
            },
            () => () => {},
        );
        f.registry.commands.set('vault/run', args => {
            runs.push(args.what);
        });
        const { el } = mounted(
            f,
            '<icon-button icon="leaf" label="Water"><On event="click"><Invoke command="run" what="water"/></On></icon-button><icon-button icon="seed"/>',
        );
        await settle();
        assert.equal(
            el.innerHTML,
            '<button class="c-icon-btn" aria-label="Water" type="button"><svg class="lucide-leaf"></svg></button><button class="c-icon-btn" type="button"><svg class="lucide-seed"></svg></button>',
        );
        const stopped: string[] = [],
            [button] = el.elements();
        for (const name of ['click', 'auxclick'])
            button.dispatch(name, {
                stopPropagation: () => stopped.push(name),
                preventDefault: () => stopped.push(`${name} default`),
            });
        await settle();
        assert.deepEqual([runs, stopped], [['water'], ['click', 'click default', 'auxclick']]);
        f.dispose();
    });
    await test('a prompt in an action passes on the entered text, written as a number when it is one, and the sequence stops when there is none', async () => {
        const f = fixture(),
            asked: unknown[] = [];
        let answer: string | null = null;
        f.frontmatter['Shelf/Dune.md'] = { page: 3 };
        f.registry.commands.set('obsidian/prompt', args => {
            asked.push(args);
            return Promise.resolve(answer);
        });
        const { el } = mounted(
            f,
            '<Read name="page" from="obsidian/propertyLocation" path="Shelf/Dune.md" property="page"/><Text>{page.value}</Text>' +
                '<html:button><On event="click"><Invoke command="obsidian/prompt" title={fill("Page? (", page.value, "/", null, ")")} value={fill(page.value)}/><Then as="entered"/>' +
                '<Choose when={entered != null}><Invoke command="std/commit" location={page} operation="set" value={parsed(entered)}/></Choose></On></html:button>',
        );
        await settle();
        const click = () => el.elements()[1].dispatch('click');
        click();
        await settle();
        assert.deepEqual(
            [asked, el.innerHTML],
            [[{ title: 'Page? (3/)', value: '3' }], '<span>3</span><button></button>'],
        );
        answer = ' 120 ';
        click();
        await settle();
        assert.strictEqual(f.locations.get('Shelf/Dune.md#page')!.value, 120);
        answer = 'two hundred';
        click();
        await settle();
        assert.deepEqual(
            [f.locations.get('Shelf/Dune.md#page')!.value, el.innerHTML],
            ['two hundred', '<span>two hundred</span><button></button>'],
        );
        f.dispose();
    });
    await test('tile cards draw their tile DOM, show the cover and has-cover only once the image loads, drop a cover that fails, and start over for a new cover', async () => {
        const f = fixture(),
            { doc } = blockElement(),
            opened: unknown[] = [];
        installPackage(
            f.registry,
            {
                namespace: 'obsidian',
                sources: [],
                elements: {
                    icon: iconElement(doc),
                },
            },
            () => () => {},
        );
        f.registry.commands.set('obsidian/open', args => {
            opened.push(args);
        });
        const rows = new Cell<Record<string, unknown>[]>([
            { path: 'Shelf/Dune.md', title: 'Dune', cover: 'app://dune.jpg', pct: 40, hover: 'Dune - Herbert' },
            { path: 'Shelf/Emma.md', cover: 'app://emma.jpg', hover: '' },
            { path: '', title: 'Loose' },
        ]);
        f.registry.resources.set('vault/rows', rows.read);
        const { el } = mounted(
            f,
            '<Read name="rows" from="rows"/><tile-cards items={rows}><tile-card path={row.path} title={row.title} cover={row.cover} meter={row.pct} hover={row.hover}>' +
                '<template:actions><icon-button icon="bookmark" label="mark"/></template:actions></tile-card></tile-cards><tile-cards items={take(rows, 0)}><tile-card/></tile-cards>',
        );
        await settle();
        const button =
            '<div class="shelf-card-actions"><button class="c-icon-btn" aria-label="mark" type="button"><svg class="lucide-bookmark"></svg></button></div>';
        const tiles = (dune: string, emma: string, duneCard = '', emmaCard = '') =>
            '<div class="shelf-row">' +
            `<div class="shelf-card shelf-card-text${duneCard}" aria-label="Dune - Herbert" data-tooltip-position="top"><span class="shelf-card-title">Dune</span>${dune}` +
            `<div class="shelf-card-shade"></div><div class="c-meter shelf-card-meter" title="40%" style="--progress: 40%"></div>${button}</div>` +
            `<div class="shelf-card shelf-card-text${emmaCard}"><span class="shelf-card-title">Emma</span>${emma}${button}</div>` +
            '<div class="shelf-card shelf-card-text" aria-label="Loose" data-tooltip-position="top"><span class="shelf-card-title">Loose</span></div></div>';
        const cover = (name: string, loaded = '') =>
            `<img class="shelf-card-cover${loaded}" alt="" width="96" height="144" decoding="async" src="app://${name}.jpg"></img>`;
        assert.equal(el.innerHTML, tiles(cover('dune'), cover('emma')));
        const images = () => el.elements().filter(node => node.localName === 'img');
        images()[0].dispatch('load');
        images()[1].dispatch('error');
        await settle();
        assert.equal(el.innerHTML, tiles(cover('dune', ' is-loaded'), '', ' has-cover'));
        rows.set([{ ...rows.value[0], cover: 'app://arrakis.jpg' }, rows.value[1], rows.value[2]]);
        await settle();
        assert.equal(el.innerHTML, tiles(cover('arrakis'), ''));
        images()[0].dispatch('load');
        await settle();
        assert.equal(el.innerHTML, tiles(cover('arrakis', ' is-loaded'), '', ' has-cover'));
        const cards = el
            .elements()
            .filter(node => (node.getAttribute('class') ?? '').startsWith('shelf-card shelf-card-text'));
        el.elements()
            .filter(node => node.localName === 'button')[0]
            .dispatch('click');
        cards[0].dispatch('click', { metaKey: true });
        cards[1].dispatch('auxclick', { button: 1 });
        cards[2].dispatch('click');
        await settle();
        assert.deepEqual(opened, [
            { path: 'Shelf/Dune.md', newTab: true },
            { path: 'Shelf/Emma.md', newTab: true },
        ]);
        f.dispose();
    });
    await test('parts splits a view into its top-level views, each with the declarations they share, and Slot renders a view value', () => {
        const f = fixture();
        f.install(
            '<Component name="each-boxed"><Arg name="content" type="view"/><Each items={parts(args.content)} as="part" key={index}><html:b><Slot view={part}/></html:b></Each></Component>',
        );
        assert.equal(
            block(
                f,
                '<each-boxed><Let name="x" value="1"/><Text>{x}</Text>two<html:i>{x + 2}</html:i></each-boxed><each-boxed/>',
            ).html,
            '<b><span>1</span></b><b>two</b><b><i>12</i></b>',
        );
        assert.throws(() => compile(source('<Slot name="content" view={x}/>')), /exactly one/);
        assert.throws(() => compile(source('<Slot view={x} row={1}/>')), /Unexpected row/);
        assert.throws(() => block(f, '<Slot view={1}/>'), /Slot view requires a view value/);
        assert.throws(() => block(f, '<Text>{parts(1)}</Text>'), /parts requires a view/);
        f.dispose();
    });
    await test('columns lay out a grid: cells, an item per child, inline styles, and stacking below the width only once the width is known', async () => {
        const f = fixture(),
            width = new Cell(0);
        f.registry.resources.set('obsidian/width', width.read);
        const { el } = mounted(
            f,
            '<columns split=" 3fr 2fr " gap={12}><column><Text>a</Text></column><column><Text>b</Text><Text>c</Text></column></columns>',
        );
        await settle();
        const grid = (classes: string) =>
            `<div class="${classes}" style="gap: 12px; --cgap: 12px; grid-template-columns: 3fr 2fr"><div class="c-column"><div class="c-column-item component"><span>a</span></div></div>` +
            '<div class="c-column"><div class="c-column-item component"><span>b</span></div><div class="c-column-item component"><span>c</span></div></div></div>';
        assert.equal(el.innerHTML, grid('c-columns'));
        width.set(500);
        await settle();
        assert.equal(el.innerHTML, grid('c-columns stacked'));
        width.set(640);
        await settle();
        assert.equal(el.innerHTML, grid('c-columns'));
        width.set(639);
        await settle();
        assert.equal(el.innerHTML, grid('c-columns stacked'));
        width.set(0);
        await settle();
        assert.equal(el.innerHTML, grid('c-columns'));
        width.set(300);
        const other = mounted(
            f,
            '<columns stack={0} gap={0} maxHeight="20em"><column><Text>a</Text></column><column/><column><Text>c</Text></column></columns><columns/>',
        );
        await settle();
        const cell = '<div class="c-column" style="max-height: 20em; overflow-y: auto">';
        assert.equal(
            other.el.innerHTML,
            '<div class="c-columns" style="gap: 24px; --cgap: 24px; grid-template-columns: repeat(3, minmax(0, 1fr))">' +
                `${cell}<div class="c-column-item component"><span>a</span></div></div>${cell}</div>${cell}<div class="c-column-item component"><span>c</span></div></div></div>` +
                '<div class="c-columns"><div class="c-columns-empty">No columns. Put each child component in a column.</div></div>',
        );
        f.dispose();
    });
    await test('the tasks of a note: - bullets only, x and X done, space, / and R open, any other mark never, fenced lines as any other', () => {
        const note = [
            '# Plan',
            '- [ ] open one',
            '- [x] done one',
            '* [x] starred',
            '+ [ ] plussed',
            '-[x] tight',
            '- [X] Done upper',
            '- [/] half',
            '- [R] review',
            '- [-] dropped',
            '- [>] moved',
            '## Tasks',
            '\t- [x] tabbed [^1]',
            '    - [ ] four spaces',
            '  \t- [x] mixed',
            '### Sub',
            '- [x] under sub',
            '```',
            '# not a heading in a fence',
            '- [ ] fenced task',
            '```',
            '## Next',
            '- [x] next section',
            '# Top',
            '- [ ] top level',
            '- [x] trailing\r',
            '- [ ]',
            '- [ ]  ',
        ].join('\n');
        assert.deepEqual(tasks(note, ''), [
            { text: 'open one', done: false, heading: 'Plan', indent: 0 },
            { text: 'done one', done: true, heading: 'Plan', indent: 0 },
            { text: 'Done upper', done: true, heading: 'Plan', indent: 0 },
            { text: 'half', done: false, heading: 'Plan', indent: 0 },
            { text: 'review', done: false, heading: 'Plan', indent: 0 },
            { text: 'tabbed [^1]', done: true, heading: 'Tasks', indent: 1 },
            { text: 'four spaces', done: false, heading: 'Tasks', indent: 2 },
            { text: 'mixed', done: true, heading: 'Tasks', indent: 2 },
            { text: 'under sub', done: true, heading: 'Sub', indent: 0 },
            { text: 'fenced task', done: false, heading: 'not a heading in a fence', indent: 0 },
            { text: 'next section', done: true, heading: 'Next', indent: 0 },
            { text: 'top level', done: false, heading: 'Top', indent: 0 },
            { text: 'trailing', done: true, heading: 'Top', indent: 0 },
        ]);
        assert.deepEqual(tasks(note, '### Sub'), [{ text: 'under sub', done: true, heading: null, indent: 0 }]);
        assert.deepEqual(tasks(note, 'Tasks'), []);
        assert.deepEqual(tasks(note, '## Tasks'), [
            { text: 'tabbed [^1]', done: true, heading: null, indent: 1 },
            { text: 'four spaces', done: false, heading: null, indent: 2 },
            { text: 'mixed', done: true, heading: null, indent: 2 },
            { text: 'under sub', done: true, heading: 'Sub', indent: 0 },
        ]);
        assert.deepEqual(
            tasks(note, '# Plan').map(task => task.text),
            [
                'open one',
                'done one',
                'Done upper',
                'half',
                'review',
                'tabbed [^1]',
                'four spaces',
                'mixed',
                'under sub',
            ],
        );
        assert.deepEqual(
            tasks(note, '# Top').map(task => task.text),
            ['top level', 'trailing'],
        );
        assert.deepEqual(tasks('## A\n```\n### code comment\n- [ ] in fence\n```\n- [x] after', '## A'), [
            { text: 'in fence', done: false, heading: 'code comment', indent: 0 },
            { text: 'after', done: true, heading: 'code comment', indent: 0 },
        ]);
        assert.deepEqual(tasks('# A\n```\n# B\n```\n- [x] after', '# A'), []);
        assert.deepEqual(tasks(note, '## Missing'), []);
        assert.deepEqual(tasks('- [x] a\r\n- [ ] b\r\n', ''), [
            { text: 'a', done: true, heading: null, indent: 0 },
            { text: 'b', done: false, heading: null, indent: 0 },
        ]);
    });
    await test('the text of a section: its exact level and trimmed heading, up to a heading of that level or higher, trimmed, null when missing or empty', () => {
        const note = [
            '# Day',
            'intro',
            '# Journal ',
            '',
            'First line.',
            '## Detail',
            'deeper',
            '',
            '# Next',
            'after',
            '## Journal',
            'second level',
            '# Empty',
            '  ',
            '# Last',
            'tail line',
            '',
        ].join('\n');
        const headings = headingsOf(note);
        assert.equal(sectionText(note, headings, '# Journal'), 'First line.\n## Detail\ndeeper');
        assert.equal(sectionText(note, headings, '#Journal'), 'First line.\n## Detail\ndeeper');
        assert.equal(sectionText(note, headings, '## Journal'), 'second level');
        assert.equal(sectionText(note, headings, '# Last'), 'tail line');
        assert.equal(sectionText(note, headings, '# Empty'), null);
        assert.equal(sectionText(note, headings, '### Journal'), null);
        assert.equal(sectionText(note, headings, 'Journal'), null);
        assert.equal(sectionText(note, [], '# Journal'), null);
    });
    await test('inline markdown reads wikilinks, web links, bold, italic and code, emphasis holding leaves, and its brick draws them', async () => {
        assert.deepEqual(
            inlineTokens(
                'Read [[ Notes/Fern | the fern ]] and [[Moss]], see [site](https://example.org/a), `x*y` **bold [[Moss]]** *it* end',
            ),
            [
                { kind: 'text', text: 'Read ' },
                { kind: 'link', target: 'Notes/Fern', label: 'the fern' },
                { kind: 'text', text: ' and ' },
                { kind: 'link', target: 'Moss', label: 'Moss' },
                { kind: 'text', text: ', see ' },
                { kind: 'url', label: 'site', href: 'https://example.org/a' },
                { kind: 'text', text: ', ' },
                { kind: 'code', text: 'x*y' },
                { kind: 'text', text: ' ' },
                {
                    kind: 'strong',
                    children: [
                        { kind: 'text', text: 'bold ' },
                        { kind: 'link', target: 'Moss', label: 'Moss' },
                    ],
                },
                { kind: 'text', text: ' ' },
                { kind: 'em', children: [{ kind: 'text', text: 'it' }] },
                { kind: 'text', text: ' end' },
            ],
        );
        assert.deepEqual(inlineTokens('**a *b* c**'), [
            { kind: 'text', text: '*' },
            { kind: 'em', children: [{ kind: 'text', text: 'a ' }] },
            { kind: 'text', text: 'b' },
            { kind: 'em', children: [{ kind: 'text', text: ' c' }] },
            { kind: 'text', text: '*' },
        ]);
        assert.deepEqual(inlineTokens(''), []);
        assert.deepEqual(inlineTokens('[[a|]] [b]() ``'), [{ kind: 'text', text: '[[a|]] [b]() ``' }]);
        const f = fixture(),
            links: unknown[] = [];
        f.registry.commands.set('obsidian/openLink', args => {
            links.push(args);
        });
        const drawn: [string, string][] = [
            ['plain', 'plain'],
            [
                'Read [[ Notes/Fern | the fern ]] and [[Moss]]',
                'Read <a class="internal-link" href="Notes/Fern">the fern</a> and <a class="internal-link" href="Moss">Moss</a>',
            ],
            [
                'see [site](https://example.org/a) now',
                'see <a href="https://example.org/a" target="_blank">site</a> now',
            ],
            [
                '`code` **bold [[Moss]] `c`** *it [w](https://w.org)*',
                '<code>code</code> <strong>bold <a class="internal-link" href="Moss">Moss</a> <code>c</code></strong> <em>it <a href="https://w.org" target="_blank">w</a></em>',
            ],
            ['**a *b* c**', '*<em>a </em>b<em> c</em>*'],
            ['multi\nline\n\n**x**', 'multi\nline\n\n<strong>x</strong>'],
            ['[[a|]] [b]() `` ** *', '[[a|]] [b]() `` *<em> </em>'],
            ['a < b & "c"', 'a < b & "c"'],
        ];
        for (const [text, html] of drawn) {
            const { el } = mounted(
                f,
                `<Text><inline-markdown text={${JSON.stringify(text)}} source="Notes/Here.md"/></Text>`,
            );
            await settle();
            assert.equal(el.innerHTML, `<span>${html}</span>`, text);
        }
        const { el } = mounted(
            f,
            '<inline-markdown text="[[Fern]] and [w](https://w.org)" source="Days/2031-01-02.md"/>',
        );
        await settle();
        const [internal, web] = el.elements();
        internal.dispatch('click', { ctrlKey: false, metaKey: false });
        internal.dispatch('click', { ctrlKey: true });
        internal.dispatch('auxclick', { button: 1 });
        internal.dispatch('auxclick', { button: 2 });
        await settle();
        assert.deepEqual(links, [
            { target: 'Fern', source: 'Days/2031-01-02.md', newTab: false },
            { target: 'Fern', source: 'Days/2031-01-02.md', newTab: true },
            { target: 'Fern', source: 'Days/2031-01-02.md', newTab: true },
        ]);
        const stopped: string[] = [];
        for (const name of ['click', 'auxclick', 'mousedown'])
            web.dispatch(name, { button: 1, stopPropagation: () => stopped.push(name) });
        assert.deepEqual(stopped, ['click', 'auxclick', 'mousedown']);
        f.dispose();
    });
    await test('replace, json and pluck: every match replaced by text taken as it is, JSON text, one member of each record', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args);
        assert.equal(call('replace', 'a.b.c', '\\.', '$&-'), 'a$&-b$&-c');
        assert.equal(call('replace', 'Sow seeds[^1] and[^note]', '\\[\\^[^\\]]+\\]', ''), 'Sow seeds and');
        assert.equal(call('replace', null, 'x', 'y'), '');
        assert.equal(call('json', 'Days/"Q1"'), '"Days/\\"Q1\\""');
        assert.deepEqual(call('pluck', [{ a: { b: 1 } }, {}, { a: { b: 1 } }], 'a.b'), [1, undefined, 1]);
    });
    await test('timeline draws its DOM: newest dated notes first and capped, tasks ticked in the task section, history groups, and the journal behind its dropdown', async () => {
        const days = [
            'Days/2031-03-02.md',
            'Days/notes.md',
            'Days/2031-03-04.md',
            'Days/2031-03-01.md',
            'Days/2031-03-03.md',
            'Days/2031-03-05.png',
        ];
        const bodies = {
            'Days/2031-03-04.md':
                '# Tasks\n- [x] Water the [[Fern|fern]][^1]\n- [ ] Not yet\n# Journal\nRain all day, **cold**.\n',
            'Days/2031-03-03.md': '# Tasks\n- [ ] Open only\n# Journal\n\n',
            'Days/2031-03-02.md': '- [x] Outside the section\n# Journal\nQuiet.',
            'Days/2031-03-01.md': '',
        };
        const garden = [
            { path: 'Plots/Garden.md', tasks: ['Prune the [[Rose]]'] },
            { path: 'Plots/Shed.v2.md', tasks: ['Oil', 'Sweep'] },
        ];
        const f = timelineFixture(days, bodies, { '2031-03-03': garden });
        const { el } = mounted(
            f,
            '<timeline query="file.inFolder(\'Days\')" limit={3} journalSection="# Journal" taskSection="# Tasks" dateFormat="dddd">' +
                withDone +
                '</timeline>',
        );
        await settle();
        const groups =
            '<div class="tasks-container tl-elsewhere"><div class="tl-task-section tl-elsewhere-note">Garden</div>' +
            taskList(['Prune the <a class="internal-link" href="Rose">Rose</a>']) +
            '</div><div class="tasks-container tl-elsewhere"><div class="tl-task-section tl-elsewhere-note">Shed.v2</div>' +
            taskList(['Oil', 'Sweep']) +
            '</div>';
        const cards = (open = false) =>
            dayCard('Days/2031-03-04.md', 'dddd:2031-03-04', {
                open,
                journal: 'Rain all day, <strong>cold</strong>.',
                tasks: `<div class="tasks-container"><div class="tl-task-section">Tasks</div>${taskList(['Water the <a class="internal-link" href="Fern">fern</a>'])}</div>`,
            }) +
            dayCard('Days/2031-03-03.md', 'dddd:2031-03-03', { elsewhere: groups }) +
            dayCard('Days/2031-03-02.md', 'dddd:2031-03-02', { journal: 'Quiet.' });
        assert.equal(el.innerHTML, timelineHtml(cards()));
        assert.deepEqual(f.queries, ["file.inFolder('Days')"]);
        const midnight = (day: number) => new Date(2031, 2, day).getTime();
        assert.deepEqual(
            f.windows,
            [4, 3, 2].map(day => ({ start: midnight(day), end: midnight(day + 1) })),
        );
        f.dispose();
    });
    await test('timeline defaults: the host folder as the query, thirty days, the section label, no dropdown or tasks when turned off, and the empty text', async () => {
        const days = Array.from(
            { length: 33 },
            (_, at) => `Log/${new Date(Date.UTC(2030, 0, at + 1)).toISOString().slice(0, 10)}.md`,
        );
        const bodies = Object.fromEntries(days.map(path => [path, '## Journal\nnote\n## Work\n- [x] done']));
        const f = timelineFixture(days, bodies);
        const shown = mounted(f, '<timeline/>');
        await settle();
        assert.deepEqual(f.queries, ['file.inFolder("")']);
        assert.equal(byClass(shown.el, 'note-card').length, 30);
        assert.equal(byClass(shown.el, 'note-date')[0].childNodes[0].nodeValue, '2030-02-02');
        const labelled = mounted(f, '<timeline query="q" limit={1} taskSection="## Work"/>');
        await settle();
        assert.equal(
            labelled.el.innerHTML,
            timelineHtml(
                dayCard('Log/2030-02-02.md', '2030-02-02', {
                    journal: 'note',
                    tasks: `<div class="tasks-container"><div class="tl-task-section">Work</div>${taskList(['done'])}</div>`,
                }),
            ),
        );
        const bare = mounted(
            f,
            '<timeline query="q" limit={1} taskSection="#  " showTasks={false} showJournalDropdown={false}/>',
        );
        await settle();
        assert.equal(bare.el.innerHTML, timelineHtml(dayCard('Log/2030-02-02.md', '2030-02-02')));
        const all = mounted(f, '<timeline query="q" limit={0}/>');
        await settle();
        assert.equal(byClass(all.el, 'note-card').length, 33);
        f.rows.set([]);
        await settle();
        assert.equal(
            all.el.innerHTML,
            '<div class="timeline-container">No daily note files found matching query.</div>',
        );
        f.dispose();
    });
    await test('timeline keeps a journal expanded across a re-render, keyed by its day, and toggles the button attributes with it', async () => {
        const days = ['Days/2031-03-04.md', 'Days/2031-03-03.md'];
        const bodies = {
            'Days/2031-03-04.md': '# Tasks\n- [ ] Sow\n# Journal\nWarm.',
            'Days/2031-03-03.md': '# Journal\nCold.',
        };
        const f = timelineFixture(days, bodies);
        const { el } = mounted(f, '<timeline query="q" journalSection="# Journal" taskSection="# Tasks"/>');
        await settle();
        const sown = {
            tasks: `<div class="tasks-container"><div class="tl-task-section">Tasks</div>${taskList(['Sow'])}</div>`,
        };
        const button = byClass(el, 'dropdown-button')[0];
        button.dispatch('click');
        await settle();
        const today = (open: boolean, ticked = false) =>
            dayCard(days[0], '2031-03-04', { journal: 'Warm.', open, ...(ticked ? sown : {}) });
        assert.equal(el.innerHTML, timelineHtml(today(true) + dayCard(days[1], '2031-03-03', { journal: 'Cold.' })));
        f.notes.set({ ...bodies, [days[0]]: '# Tasks\n- [x] Sow\n# Journal\nWarm.' });
        await settle();
        assert.equal(
            el.innerHTML,
            timelineHtml(today(true, true) + dayCard(days[1], '2031-03-03', { journal: 'Cold.' })),
        );
        assert.equal(byClass(el, 'dropdown-button')[0], button);
        f.rows.set([{ path: 'Days/2031-03-05.md', name: '2031-03-05' }, ...f.rows.value]);
        f.notes.set({ ...f.notes.value, 'Days/2031-03-05.md': '' });
        await settle();
        assert.equal(
            el.innerHTML,
            timelineHtml(
                dayCard('Days/2031-03-05.md', '2031-03-05') +
                    today(true, true) +
                    dayCard(days[1], '2031-03-03', { journal: 'Cold.' }),
            ),
        );
        button.dispatch('click');
        await settle();
        assert.equal(
            el.innerHTML,
            timelineHtml(
                dayCard('Days/2031-03-05.md', '2031-03-05') +
                    today(false, true) +
                    dayCard(days[1], '2031-03-03', { journal: 'Cold.' }),
            ),
        );
        f.dispose();
    });
    await test('timeline navigation: a date opens its day on a left or middle press only, a history label its note, a link its target from the note it is in; presses start no selection outside the journal, buttons and links', async () => {
        const days = ['Days/2031-03-04.md'];
        const f = timelineFixture(
            days,
            { 'Days/2031-03-04.md': '- [x] See [[Fern]]\n# Journal\nAbout [[Moss]].' },
            { '2031-03-04': [{ path: 'Plots/Garden.md', tasks: ['Fix [[Gate]]'] }] },
        );
        const { el } = mounted(f, '<timeline query="q" journalSection="# Journal">' + withDone + '</timeline>');
        await settle();
        const press = (node: any, button: number) => {
            let prevented = false;
            node.dispatch('mousedown', {
                button,
                preventDefault: () => {
                    prevented = true;
                },
            });
            return prevented;
        };
        const [date] = byClass(el, 'note-date'),
            [label] = byClass(el, 'tl-elsewhere-note');
        assert.deepEqual([press(date, 0), press(date, 1), press(date, 2)], [true, true, true]);
        await settle();
        assert.deepEqual(f.opened.splice(0), [
            { path: days[0], newTab: false },
            { path: days[0], newTab: true },
        ]);
        press(label, 0);
        press(label, 1);
        await settle();
        assert.deepEqual(f.opened.splice(0), [
            { path: 'Plots/Garden.md', newTab: false },
            { path: 'Plots/Garden.md', newTab: true },
        ]);
        for (const link of el.elements().filter(node => node.localName === 'a'))
            link.dispatch('click', { ctrlKey: false, metaKey: false });
        await settle();
        assert.deepEqual(f.links, [
            { target: 'Fern', source: days[0], newTab: false },
            { target: 'Gate', source: 'Plots/Garden.md', newTab: false },
            { target: 'Moss', source: days[0], newTab: false },
        ]);
        const [container] = byClass(el, 'timeline-container'),
            [journal] = byClass(el, 'journal-text'),
            [toggle] = byClass(el, 'dropdown-button');
        assert.deepEqual(
            [
                press(container, 0),
                press(journal, 0),
                press(toggle, 0),
                press(
                    el.elements().find(node => node.localName === 'a'),
                    0,
                ),
            ],
            [true, false, false, false],
        );
        assert.deepEqual(
            [byClass(el, 'tasks-container')[0], byClass(el, 'task-item')[0], byClass(el, 'note-card')[0]].map(
                node => node.listeners.size,
            ),
            [0, 0, 0],
        );
        assert.deepEqual(f.opened, []);
        f.dispose();
    });
    await test('an On with default="prevent" replaces the default of its event whether or not it acts, on native elements only', async () => {
        const f = fixture();
        assert.throws(
            () => compile(source('<html:div><On event="click" default="stop"/></html:div>')),
            /default takes "prevent"/,
        );
        assert.throws(() => block(f, '<pill><On event="mousedown" default="prevent"/>x</pill>'), /native element/);
        const { el } = mounted(f, '<html:p><On event="mousedown" default="prevent"/><On event="click"/>x</html:p>');
        await settle();
        const [p] = el.elements(),
            prevented: string[] = [];
        for (const name of ['mousedown', 'click'])
            p.dispatch(name, {
                preventDefault: () => {
                    prevented.push(name);
                },
            });
        assert.deepEqual(prevented, ['mousedown']);
        f.dispose();
    });
    await test('bookmarks answer the plugin items as plain data, again on its changed event, and null while the plugin is not enabled', () => {
        let changed: (() => void) | undefined;
        const instance = {
            items: [
                {
                    type: 'group',
                    title: 'Trails',
                    ctime: 1,
                    items: [
                        { type: 'file', path: 'Trails/Ridge.md', subpath: '#Climb', ctime: 2 },
                        { type: 'search', query: 'moss' },
                    ],
                },
            ] as unknown[],
            on: (_name: string, callback: () => void) => {
                changed = callback;
                return 'ref';
            },
            offref: () => {
                changed = undefined;
            },
        };
        const plugin = { enabled: true, instance },
            app = { internalPlugins: { getPluginById: (id: string) => (id === 'bookmarks' ? plugin : null) } } as any;
        const store = new ResourceStore(),
            resource = bookmarks(app),
            lease = store.acquire(resource, {});
        assert.equal(resource.kept, true);
        assert.deepEqual(lease.snapshot, {
            status: 'ready',
            revision: 1,
            value: [
                {
                    type: 'group',
                    title: 'Trails',
                    items: [
                        { type: 'file', path: 'Trails/Ridge.md', subpath: '#Climb' },
                        { type: 'search', query: 'moss' },
                    ],
                },
            ],
        });
        instance.items = [{ type: 'url', title: 'Map', url: 'https://example.org' }, { type: 'graph' }];
        changed!();
        assert.deepEqual(lease.snapshot, {
            status: 'ready',
            revision: 2,
            value: [{ type: 'url', title: 'Map', url: 'https://example.org' }, { type: 'graph' }],
        });
        lease.release();
        assert.equal(changed, undefined);
        plugin.enabled = false;
        const disabled = store.acquire(resource, {}),
            missing = store.acquire(bookmarks({ internalPlugins: { getPluginById: () => null } } as any), {});
        assert.deepEqual(
            [disabled.snapshot, missing.snapshot],
            [
                { status: 'ready', revision: 1, value: null },
                { status: 'ready', revision: 1, value: null },
            ],
        );
        store.dispose();
    });
    await test('a bookmark opens what it names: a file or a folder note in this tab or a new one, a search, the graph and a link, and a group nothing', async () => {
        const note = (path: string) => Object.assign(new TFile(), { path }),
            files: Record<string, TFile> = {
                'Trails/Ridge.md': note('Trails/Ridge.md'),
                'Trails.md': note('Trails.md'),
            };
        const opened: unknown[] = [];
        const app = {
            vault: { getAbstractFileByPath: (path: string) => files[path] ?? null },
            workspace: {
                getLeaf: (newTab: boolean) => ({
                    openFile: async (file: TFile) => {
                        opened.push(['file', file.path, newTab]);
                    },
                }),
            },
            internalPlugins: {
                getPluginById: (id: string) => ({
                    instance: { openGlobalSearch: (query: string) => opened.push([id, query]) },
                }),
            },
            commands: { executeCommandById: (id: string) => opened.push(['command', id]) },
        } as any;
        const global = globalThis as any,
            before = global.window;
        global.window = { open: (url: string) => opened.push(['window', url]) };
        try {
            const open = openBookmark(app);
            for (const [item, newTab] of [
                [{ type: 'file', path: 'Trails/Ridge.md' }, false],
                [{ type: 'file', path: 'Trails/Ridge.md' }, true],
                [{ type: 'folder', path: 'Trails' }, true],
                [{ type: 'folder', path: 'Meadows' }, false],
                [{ type: 'search', query: 'moss' }, true],
                [{ type: 'graph' }, false],
                [{ type: 'url', url: 'https://example.org' }, true],
                [{ type: 'group', items: [] }, false],
            ] as const)
                await open({ item, newTab }, { event: {} });
            assert.deepEqual(opened, [
                ['file', 'Trails/Ridge.md', false],
                ['file', 'Trails/Ridge.md', true],
                ['file', 'Trails.md', true],
                ['global-search', 'moss'],
                ['command', 'graph:open'],
                ['window', 'https://example.org'],
            ]);
            await assert.rejects(async () => open({ item: null, newTab: false }, { event: {} }), /requires a bookmark/);
        } finally {
            global.window = before;
        }
    });
    await test('rows weigh their notes: one each, their open tasks with SUM, after WHERE, and none while an UNLESS query matches', async () => {
        const global = globalThis as any,
            saved = { window: global.window, document: global.document };
        global.window = { setTimeout, clearTimeout };
        global.document = { body: { createDiv: () => ({ style: {}, remove() {} }) } };
        const note = (path: string) => Object.assign(new TFile(), { path, basename: path.replace(/^.*\/|\.md$/g, '') });
        const base = Object.assign(new TFile(), { path: 'Garden.base', basename: 'Garden', extension: 'base' }),
            [fern, moss, oak] = ['Plants/Fern.md', 'Plants/Moss.md', 'Plants/Oak.md'].map(note);
        const tasks: Record<string, string[]> = {
            'Plants/Fern.md': [' ', '/', 'x'],
            'Plants/Moss.md': ['x'],
            'Plants/Oak.md': [' ', ' ', ' '],
        };
        const matches: Record<string, TFile[]> = {
            'view:Beds': [fern, moss, oak],
            'file.hasTag("wild")': [fern, moss],
            'file.hasTag("frost")': [],
        };
        const { app, controllers } = baseQueries({
            base,
            views: ['Beds'],
            matches: query => matches[query],
            cache: file => ({ listItems: (tasks[file.path] ?? []).map(task => ({ task })) }),
        });
        const store = new ResourceStore(),
            rows = queryRows(app),
            leases: Lease<Record<string, unknown>[]>[] = [];
        const read = async (query: string) => {
            const lease = store.acquire(rows, { query });
            leases.push(lease);
            for (let i = 0; i < 40 && lease.snapshot.status === 'pending'; i++) await wait(25);
            return lease;
        };
        const weighed = (lease: Lease<Record<string, unknown>[]>, field?: string) =>
            values.weigh.invoke({ items: (lease.snapshot as { value: unknown }).value, field });
        try {
            const entry = (name: string, weight = 1, label = name) => ({
                path: `Plants/${name}.md`,
                name,
                weight,
                label,
            });
            assert.deepEqual(weighed(await read('Garden.base#Beds')), [entry('Fern'), entry('Moss'), entry('Oak')]);
            assert.deepEqual(weighed(await read('Garden.base#Beds SUM openTasks'), 'openTasks'), [
                entry('Fern', 2, 'Fern - 2'),
                entry('Oak', 3, 'Oak - 3'),
            ]);
            assert.deepEqual(weighed(await read('Garden.base#Beds WHERE openTasks > 2')), [entry('Oak')]);
            const unless = await read('file.hasTag("wild") UNLESS file.hasTag("frost")');
            assert.deepEqual(weighed(unless), [entry('Fern'), entry('Moss')]);
            const frost = controllers.find(controller => controller.query.filter === 'file.hasTag("frost")');
            matches['file.hasTag("frost")'] = [oak];
            frost.update();
            await wait(250);
            assert.deepEqual(weighed(unless), []);
            matches['file.hasTag("frost")'] = [];
            frost.update();
            await wait(250);
            assert.deepEqual(weighed(unless), [entry('Fern'), entry('Moss')]);
        } finally {
            leases.forEach(lease => lease.release());
            store.dispose();
            disposeAllFeeds();
            global.window = saved.window;
            global.document = saved.document;
        }
    });
    await test('the list functions say a badge: a record by key, its lists gathered by keys, records walked depth first, the first of each path, a summed field and a key in pairs', () => {
        const call = (name: keyof typeof values, ...args: unknown[]) => positional(values[name], args) as any;
        const counts = call('record', 'Trails/Ridge.md', [{ path: 'a' }], 'Moss.md', [{ path: 'b' }, { path: 'a' }]);
        assert.deepEqual(counts, { 'Trails/Ridge.md': [{ path: 'a' }], 'Moss.md': [{ path: 'b' }, { path: 'a' }] });
        assert.throws(() => call('record', 'odd'), /a value for each key/);
        assert.deepEqual(
            [call('get', counts, 'Moss.md'), call('get', counts, 'Trails'), call('get', counts, undefined)],
            [[{ path: 'b' }, { path: 'a' }], null, null],
        );
        assert.deepEqual(call('gather', counts, ['Moss.md', undefined, 'Nowhere', 'Trails/Ridge.md']), [
            { path: 'b' },
            { path: 'a' },
            { path: 'a' },
        ]);
        assert.deepEqual(call('unique', call('gather', counts, ['Moss.md', 'Trails/Ridge.md']), 'path'), [
            { path: 'b' },
            { path: 'a' },
        ]);
        const tree = [
            { title: 'A', items: [{ title: 'A1' }, { title: 'A2', items: [{ title: 'A2a' }] }] },
            { title: 'B' },
        ];
        assert.deepEqual(call('pluck', call('depthFirst', tree, 'items'), 'title'), ['A', 'A1', 'A2', 'A2a', 'B']);
        assert.deepEqual(call('flatten', call('pluck', tree, 'items')), [
            { title: 'A1' },
            { title: 'A2', items: [{ title: 'A2a' }] },
        ]);
        assert.deepEqual(
            [call('sum', [1, '2', 'x']), call('sum', [{ weight: 2 }, { weight: 3 }, {}], 'weight')],
            [3, 5],
        );
        assert.deepEqual(
            [
                call('keyed', 'Trails:footprints, Seeds : sprout,Bad,Trails:map,:x', 'Trails'),
                call('keyed', 'Trails:footprints, Seeds : sprout', 'Seeds'),
                call('keyed', 'a:b', 'Bad'),
            ],
            ['map', 'sprout', null],
        );
        assert.deepEqual(
            call(
                'weigh',
                [
                    { path: 'p', name: 'P', openTasks: 0 },
                    { path: 'q', name: 'Q', openTasks: '4' },
                ],
                'openTasks',
            ),
            [{ path: 'q', name: 'Q', weight: 4, label: 'Q - 4' }],
        );
    });
    await test('a flyout renders its content on the body under its anchor, kept in the window, flipped above, and gone with its call', async () => {
        const f = fixture(),
            open = new Cell(false),
            events: unknown[] = [];
        f.registry.resources.set('vault/open', open.read);
        f.registry.commands.set('vault/note', args => {
            events.push(args.what);
        });
        const { el, doc } = mounted(
            f,
            '<Read name="open" from="open"/><html:button class="anchor"><flyout when={open} delay={20}>' +
                '<On event="leave"><Invoke command="note" what="leave"/></On><On event="outside"><Invoke command="note" what="outside"/></On><html:div class="pop"><Text>hi</Text></html:div></flyout></html:button>',
        );
        doc.boxes.set('pop', { left: 0, top: 0, width: 200, height: 100 });
        const placed = async (left: number, top: number) => {
            doc.boxes.set('anchor', { left, top, width: 40, height: 30 });
            open.set(true);
            await settle();
            const html = doc.body.innerHTML;
            open.set(false);
            await settle();
            assert.equal(doc.body.innerHTML, '');
            return html;
        };
        await settle();
        assert.equal(el.innerHTML, '<button class="anchor"></button>');
        assert.equal(await placed(100, 50), '<div class="pop" style="left: 20px; top: 86px"><span>hi</span></div>');
        assert.equal(await placed(0, 50), '<div class="pop" style="left: 8px; top: 86px"><span>hi</span></div>');
        assert.equal(await placed(960, 50), '<div class="pop" style="left: 792px; top: 86px"><span>hi</span></div>');
        assert.equal(await placed(100, 700), '<div class="pop" style="left: 20px; top: 594px"><span>hi</span></div>');
        open.set(true);
        await settle();
        const [anchor] = el.elements(),
            [pop] = doc.body.elements(),
            stray = doc.createElement('div');
        doc.body.append(stray);
        anchor.dispatch('mouseleave');
        await wait(10);
        pop.dispatch('mouseenter');
        await wait(40);
        assert.deepEqual(events, []);
        pop.dispatch('mouseleave');
        await wait(10);
        anchor.dispatch('mouseenter');
        await wait(40);
        assert.deepEqual(events, []);
        anchor.dispatch('mouseleave');
        await wait(40);
        assert.deepEqual(events, ['leave']);
        doc.dispatch('mousedown', pop);
        doc.dispatch('mousedown', anchor);
        doc.dispatch('mousedown', stray);
        await settle();
        assert.deepEqual(events, ['leave', 'outside']);
        f.dispose();
        assert.deepEqual([doc.body.childNodes.length, doc.listeners.get('mousedown')?.size], [1, 0]);
    });
    await test('launcher tiles draw a grid: icon, label, the badge of their own query or of their rows by path, 99+, and a tooltip of the first ten', async () => {
        const f = fixture(),
            host = launcherHost(f);
        host.bookmarked.set([
            { type: 'file', path: 'Loose.md' },
            {
                type: 'group',
                title: 'Trails',
                items: [
                    { type: 'file', path: 'Trails/Ridge.md' },
                    { type: 'group', title: 'Nested', items: [{ type: 'file', path: 'Trails/Brook.md' }] },
                    { type: 'search', query: 'moss' },
                ],
            },
            { type: 'group', title: 'Seeds', items: [] },
            { type: 'group', title: 'Tools', items: [{ type: 'file', path: 'Tools/Rake.md' }] },
        ]);
        host.query('ridge').set([
            { path: 'Plants/Fern.md', name: 'Fern', openTasks: 2 },
            { path: 'Plants/Oak.md', name: 'Oak', openTasks: 0 },
        ]);
        host.query('brook').set([
            { path: 'Plants/Fern.md', name: 'Fern' },
            { path: 'Plants/Moss.md', name: 'Moss' },
        ]);
        host.query('tools').set(
            Array.from({ length: 12 }, (_, at) => ({
                path: `Shed/Item ${at + 1}.md`,
                name: `Item ${at + 1}`,
                openTasks: 10,
            })),
        );
        const { el } = mounted(
            f,
            '<Read name="ridge" from="obsidian/rows" query="ridge"/><Read name="brook" from="obsidian/rows" query="brook"/><Read name="tools" from="obsidian/rows" query="tools"/>' +
                '<launcher icons="Trails:footprints, Seeds : sprout,Bad" columns={3} showLabels={true} badges={record("Tools", weigh(tools, "openTasks"))}' +
                ' rowBadges={record("Trails/Ridge.md", weigh(ridge, "openTasks"), "Trails/Brook.md", weigh(brook))}/>',
        );
        await settle();
        const listed = Array.from({ length: 10 }, (_, at) => `Item ${at + 1} - 10`).join('\n') + '\n…and 2 more';
        const tile = (title: string, icon: string, badge = '') =>
            `<button class="launcher-tile" aria-label="${title}"><span class="launcher-tile-icon">${svg(icon)}</span><span class="launcher-tile-label">${title}</span>${badge}</button>`;
        assert.equal(
            el.innerHTML,
            '<div class="launcher-container"><div class="launcher-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">' +
                tile(
                    'Trails',
                    'footprints',
                    '<span class="c-pill accent launcher-tile-badge" aria-label="Fern - 2\nMoss">3</span>',
                ) +
                tile('Seeds', 'sprout') +
                tile(
                    'Tools',
                    'bookmark',
                    `<span class="c-pill accent launcher-tile-badge" aria-label="${listed}">99+</span>`,
                ) +
                '</div></div>',
        );
        host.query('tools').set([]);
        host.query('brook').set([]);
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="launcher-container"><div class="launcher-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">' +
                tile(
                    'Trails',
                    'footprints',
                    '<span class="c-pill accent launcher-tile-badge" aria-label="Fern - 2">2</span>',
                ) +
                tile('Seeds', 'sprout') +
                tile('Tools', 'bookmark') +
                '</div></div>',
        );
        f.dispose();
    });
    await test('a launcher click pins the flyout of its tile, a second click or a mousedown outside the block closes it, another tile moves it, and an entry opens and closes it', async () => {
        const f = fixture(),
            host = launcherHost(f);
        host.bookmarked.set([
            {
                type: 'group',
                title: 'Trails',
                items: [
                    { type: 'file', path: 'Trails/Ridge.md' },
                    { type: 'group', title: 'Nested', items: [{ type: 'file', path: 'Trails/Brook.md' }] },
                    { type: 'search', query: 'moss' },
                ],
            },
            { type: 'group', title: 'Seeds' },
        ]);
        host.query('ridge').set([{ path: 'Plants/Fern.md', name: 'Fern', openTasks: 2 }]);
        host.query('brook').set(
            Array.from({ length: 120 }, (_, at) => ({ path: `Plants/${at}.md`, name: String(at) })),
        );
        const { el, doc } = mounted(
            f,
            '<Read name="ridge" from="obsidian/rows" query="ridge"/><Read name="brook" from="obsidian/rows" query="brook"/>' +
                '<launcher trigger="click" flyoutLimit={5} rowBadges={record("Trails/Ridge.md", weigh(ridge, "openTasks"), "Trails/Brook.md", weigh(brook))}/>',
        );
        await settle();
        const [trails, seeds] = el.elements().filter(node => node.getAttribute('class') === 'launcher-tile'),
            stray = doc.createElement('div');
        doc.body.append(stray);
        const entry = (icon: string, label: string, count = '') =>
            `<div class="launcher-flyout-entry"><span class="launcher-flyout-entry-icon">${svg(icon)}</span><span class="launcher-flyout-entry-label">${label}</span>` +
            (count && `<span class="c-pill launcher-flyout-entry-count">${count}</span>`) +
            '</div>';
        const flyout = (title: string, list: string) =>
            `<div class="launcher-flyout" style="left: 8px; top: 6px"><div class="launcher-flyout-title">${title}</div><div class="launcher-flyout-list" style="max-height: 10.5em">${list}</div></div>`;
        const trailsFlyout = flyout(
            'Trails',
            entry('file-text', 'Ridge', '2') +
                '<div class="launcher-flyout-subtitle">Nested</div>' +
                entry('file-text', 'Brook', '99+') +
                entry('search', 'moss'),
        );
        const seedsFlyout = flyout('Seeds', '<div class="launcher-empty">Empty group.</div>');
        const shown = () => doc.body.innerHTML.replace('<div></div>', '');
        trails.dispatch('click');
        await settle();
        assert.equal(shown(), trailsFlyout);
        trails.dispatch('mouseleave');
        await wait(250);
        assert.equal(shown(), trailsFlyout);
        doc.dispatch('mousedown', trails);
        doc.dispatch(
            'mousedown',
            doc.body.elements().find(node => node.getAttribute('class') === 'launcher-flyout-title')!,
        );
        await settle();
        assert.equal(shown(), trailsFlyout);
        seeds.dispatch('click');
        await settle();
        assert.equal(shown(), seedsFlyout);
        seeds.dispatch('click');
        await settle();
        assert.equal(shown(), '');
        trails.dispatch('click');
        await settle();
        doc.dispatch('mousedown', stray);
        await settle();
        assert.equal(shown(), '');
        trails.dispatch('click');
        await settle();
        const [ridge, brook] = doc.body
            .elements()
            .filter(node => node.getAttribute('class') === 'launcher-flyout-entry');
        brook.dispatch('auxclick', { button: 1 });
        await settle();
        assert.equal(shown(), trailsFlyout);
        ridge.dispatch('click', { metaKey: true });
        await settle();
        assert.equal(shown(), '');
        assert.deepEqual(host.opened, [
            { item: { type: 'file', path: 'Trails/Brook.md' }, newTab: true },
            { item: { type: 'file', path: 'Trails/Ridge.md' }, newTab: true },
        ]);
        trails.dispatch('click');
        await settle();
        f.dispose();
        assert.deepEqual([shown(), doc.listeners.get('mousedown')?.size], ['', 0]);
    });
    await test('a hover launcher opens on mouseenter and hides 180 ms after the mouse leaves tile and flyout, unless it comes back, and stays while pinned', async () => {
        const f = fixture(),
            host = launcherHost(f);
        host.bookmarked.set([
            { type: 'group', title: 'Trails', items: [{ type: 'url', url: 'https://example.org' }] },
            { type: 'group', title: 'Seeds', items: [{ type: 'graph' }] },
        ]);
        const { el, doc } = mounted(f, '<launcher/>');
        await settle();
        const [trails, seeds] = el.elements().filter(node => node.getAttribute('class') === 'launcher-tile');
        const title = () =>
            doc.body.elements().find(node => node.getAttribute('class') === 'launcher-flyout-title')?.innerHTML ?? null;
        const flyout = () => doc.body.elements().find(node => node.getAttribute('class') === 'launcher-flyout')!;
        trails.dispatch('mouseenter');
        await settle();
        assert.equal(title(), 'Trails');
        trails.dispatch('mouseleave');
        await wait(100);
        flyout().dispatch('mouseenter');
        await wait(150);
        assert.equal(title(), 'Trails');
        flyout().dispatch('mouseleave');
        await wait(150);
        assert.equal(title(), 'Trails');
        await wait(60);
        assert.equal(title(), null);
        trails.dispatch('mouseenter');
        await settle();
        seeds.dispatch('mouseenter');
        await settle();
        assert.equal(title(), 'Seeds');
        seeds.dispatch('click');
        await settle();
        assert.equal(title(), null);
        seeds.dispatch('click');
        await settle();
        seeds.dispatch('mouseleave');
        trails.dispatch('mouseenter');
        await wait(250);
        assert.equal(title(), 'Seeds');
        doc.dispatch('mousedown', doc.body);
        await settle();
        assert.equal(title(), null);
        f.dispose();
    });
    await test('launcher chips draw a row: the items of the groups, the notes of a query newest first, and the notice without the Bookmarks plugin', async () => {
        const f = fixture(),
            host = launcherHost(f);
        host.bookmarked.set([
            {
                type: 'group',
                title: 'Trails',
                items: [
                    { type: 'file', path: 'Trails/Ridge.md', title: 'High ridge' },
                    { type: 'group', title: 'Nested', items: [] },
                    { type: 'search', query: 'moss' },
                ],
            },
            {
                type: 'group',
                title: 'Seeds',
                items: [
                    { type: 'folder', path: 'Seeds' },
                    { type: 'url', url: 'https://example.org' },
                ],
            },
            { type: 'group', title: 'Empty' },
        ]);
        host.query('file.hasTag("wild")').set([
            { path: 'Plants/Moss.md', mtime: 1 },
            { path: 'Plants/Fern.base', mtime: 3 },
            { path: 'Plants/Old.canvas', mtime: 2 },
        ]);
        const { el } = mounted(
            f,
            '<launcher variant="chips" groups=" Seeds, Trails,Nowhere"/><launcher variant="chips" groups="Empty"/><launcher query="file.hasTag(&quot;wild&quot;)"/><launcher groups="Nowhere"/>',
        );
        await settle();
        const chip = (icon: string, label: string) =>
            `<div class="launcher-chip"><span class="launcher-chip-icon">${svg(icon)}</span><span class="launcher-chip-label">${label}</span></div>`;
        assert.equal(
            el.innerHTML,
            '<div class="launcher-container"><div class="launcher-chip-row">' +
                chip('folder', 'folder') +
                chip('globe', 'https://example.org') +
                chip('file-text', 'High ridge') +
                chip('bookmark', 'Nested') +
                chip('search', 'moss') +
                '</div></div><div class="launcher-container"></div>' +
                '<div class="launcher-container"><div class="launcher-chip-row">' +
                chip('layout-list', 'Fern') +
                chip('file-text', 'Old') +
                chip('file-text', 'Moss') +
                '</div></div>' +
                '<div class="launcher-container"></div>',
        );
        const chips = el.elements().filter(node => node.getAttribute('class') === 'launcher-chip');
        chips[2].dispatch('click', { ctrlKey: true });
        chips[5].dispatch('click', { ctrlKey: false, metaKey: false });
        chips[0].dispatch('auxclick', { button: 1 });
        chips[0].dispatch('auxclick', { button: 2 });
        await settle();
        assert.deepEqual(host.opened, [
            { item: { type: 'file', path: 'Trails/Ridge.md', title: 'High ridge' }, newTab: true },
            { item: { type: 'file', path: 'Plants/Fern.base' }, newTab: false },
            { item: { type: 'folder', path: 'Seeds' }, newTab: true },
        ]);
        host.query('file.hasTag("wild")').set([{ path: 'Plants/Moss.md', mtime: 9 }]);
        host.bookmarked.set(null);
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="launcher-container"><div class="launcher-empty">Bookmarks plugin is not enabled.</div></div>'.repeat(
                2,
            ) +
                '<div class="launcher-container"><div class="launcher-chip-row">' +
                chip('file-text', 'Moss') +
                '</div></div>' +
                '<div class="launcher-container"><div class="launcher-empty">Bookmarks plugin is not enabled.</div></div>',
        );
        f.dispose();
    });
    await test('setIn replaces one value at a path through lists and records, sharing the rest; removeAt, indexOf, record and fixed', () => {
        const registry = new Registry();
        builtins(registry);
        const call = (name: string, ...args: unknown[]) => registry.function(name, {}, 'vault')(args) as any;
        const log = [
            {
                name: 'Row',
                sets: [
                    { reps: '8', done: false },
                    { reps: '9', done: true },
                ],
            },
            { name: 'Dip', sets: [] },
        ];
        const next = call('setIn', log, '10', 0, 'sets', 1, 'reps');
        assert.equal(
            JSON.stringify(next),
            JSON.stringify([
                {
                    name: 'Row',
                    sets: [
                        { reps: '8', done: false },
                        { reps: '10', done: true },
                    ],
                },
                { name: 'Dip', sets: [] },
            ]),
        );
        assert.equal(log[0].sets[1].reps, '9');
        assert(next[1] === log[1] && next[0].sets[0] === log[0].sets[0]);
        assert.deepEqual(call('setIn', { a: 1 }, 2, 'b'), { a: 1, b: 2 });
        assert.equal(call('setIn', [1], 'whole'), 'whole');
        assert.throws(() => call('setIn', log, 'x', 2, 'name'), /No item at position 2/);
        assert.throws(() => call('setIn', log, 'x', '0', 'name'), /No item at position 0/);
        assert.throws(() => call('setIn', log, 'x', 0, 'name', 'first'), /No member first in Row/);
        assert.throws(() => call('setIn', {}, 'x', '__proto__'), /Invalid member name __proto__/);
        assert.deepEqual(call('removeAt', ['a', 'b', 'c'], 1), ['a', 'c']);
        assert.throws(() => call('removeAt', ['a'], 1), /No item at position 1/);
        assert.deepEqual(
            [
                call('indexOf', ['Mon', 'Wed', 'Mon'], 'Mon'),
                call('indexOf', [1, 2], '2'),
                call('indexOf', [null], undefined),
            ],
            [0, -1, 0],
        );
        assert.equal(
            JSON.stringify(call('record', 'id', 'r1', 'name', '', 'days', [])),
            '{"id":"r1","name":"","days":[]}',
        );
        assert.deepEqual(
            [call('fixed', 2, 1), call('fixed', -0.4, 0), call('fixed', 2.25, 1), call('fixed', NaN, 0)],
            ['2.0', '-0', '2.3', 'NaN'],
        );
    });
    await test('an action reads an input as the number it holds and as the raw text typed into it', async () => {
        const f = fixture(),
            seen: unknown[] = [];
        f.registry.commands.set('vault/record', args => {
            seen.push(args);
        });
        const { el } = mounted(
            f,
            '<html:input type="number"><On event="change"><Invoke command="record" value={event.value} text={event.text}/></On></html:input>',
        );
        await settle();
        const input = el.elements()[0];
        input.dispatch('change', { target: { type: 'number', value: '07.50', valueAsNumber: 7.5 } });
        input.dispatch('change', { target: { type: 'number', value: '', valueAsNumber: NaN } });
        input.dispatch('change', { target: { type: 'text', value: ' Bench ' } });
        await settle();
        assert.deepEqual(seen, [
            { value: 7.5, text: '07.50' },
            { value: NaN, text: '' },
            { value: ' Bench ', text: ' Bench ' },
        ]);
        f.dispose();
    });
    await test('the Obsidian package shows a notice with a message and makes a new unique id each time', async () => {
        const commands = obsidianPackage({} as any, { key: () => '', open: () => {} }, untrusted).commands!,
            context = { event: {} };
        Notice.shown.length = 0;
        await commands.notice({ message: 'Routine deleted' }, context);
        assert.deepEqual(Notice.shown, ['Routine deleted']);
        const [one, two] = [commands.uniqueId({}, context), commands.uniqueId({}, context)] as string[];
        assert.match(one, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.notEqual(one, two);
    });
    await test('a package installed later renders the blocks waiting for its component, its uninstall fails them loudly over their last content, and a reinstall renders them', async () => {
        const app: any = {
            loadLocalStorage: () => null,
            saveLocalStorage: () => {},
            workspace: { onLayoutReady: () => {} },
            vault: { on: () => ({}), offref: () => {}, getAbstractFileByPath: () => null, getFiles: () => [] },
            metadataCache: { on: () => ({}), offref: () => {} },
        };
        const styles: string[] = [],
            globals = globalThis as any,
            before = globals.document;
        globals.document = {
            createElement: () => {
                const style = { textContent: '', remove: () => styles.splice(styles.indexOf(style.textContent), 1) };
                return style;
            },
            head: { append: (style: { textContent: string }) => styles.push(style.textContent) },
        };
        try {
            const owner = new Lifetime(),
                runtime = new ComposedRuntime(app, owner, untrusted),
                { el } = blockElement();
            styles.length = 0;
            runtime.mount(compile(source('<demo:greeting name="sam"/>')), el, owner, { kind: 'note', path: 'Note.md' });
            await settle();
            const waiting =
                '<div class="component-error" role="alert">Test.component:1:1: Unknown definitions name demo:greeting</div>';
            assert.equal(el.innerHTML, waiting);
            const demo = {
                namespace: 'demo',
                functions: { shout: pure(['text'], ({ text }) => String(text).toUpperCase()) },
                sources: [
                    {
                        path: 'demo/demo.component',
                        text: '<Component name="greeting"><Arg name="name" type="string"/><html:b class="hi">{shout(args.name)}</html:b></Component>',
                    },
                    { path: 'demo/demo.css', text: '.hi { color: red; }' },
                ],
            };
            const uninstall = runtime.installPackage(demo);
            await settle();
            assert.deepEqual([el.innerHTML, styles], ['<b class="hi">SAM</b>', ['.hi { color: red; }']]);
            uninstall();
            await settle();
            assert.deepEqual(
                [el.innerHTML, styles, runtime.registry.functions.has('demo/shout')],
                [waiting + '<b class="hi">SAM</b>', [], false],
            );
            runtime.installPackage(demo);
            await settle();
            assert.equal(el.innerHTML, '<b class="hi">SAM</b>');
            owner.dispose();
            assert.deepEqual(styles, []);
        } finally {
            globals.document = before;
        }
    });
    await views(test);
    await scriptViews(test);
    /** A mock app over notes by path: what the Obsidian package reads, and a log of the folders and notes it creates, what it opens and what it searches. */
    const notesApp = (paths: string[], dailyNotes: { enabled: boolean; instance: unknown } | null = null) => {
        const files = new Map<string, TFile>(),
            folders = new Set<string>(),
            log: unknown[][] = [],
            listeners = new Set<() => void>();
        const add = (path: string) => {
            const file = Object.assign(new TFile(), { path, basename: path.split('/').pop()!.replace(/\.md$/, '') });
            files.set(path, file);
            return file;
        };
        paths.forEach(add);
        const app: any = {
            vault: {
                getAbstractFileByPath: (path: string) => files.get(path) ?? null,
                getFileByPath: (path: string) => files.get(path) ?? null,
                getFolderByPath: (path: string) => (folders.has(path) ? {} : null),
                createFolder: async (path: string) => {
                    folders.add(path);
                    log.push(['folder', path]);
                },
                create: async (path: string, text: string) => {
                    if (path.includes('/') && !folders.has(path.slice(0, path.lastIndexOf('/'))))
                        throw new Error('Folder does not exist');
                    const file = add(path);
                    log.push(['create', path, text]);
                    listeners.forEach(listener => listener());
                    return file;
                },
                on: (_name: string, listener: () => void) => {
                    listeners.add(listener);
                    return listener;
                },
                offref: (listener: () => void) => {
                    listeners.delete(listener);
                },
            },
            workspace: {
                getLeaf: (newTab: boolean) => ({
                    openFile: async (file: TFile) => {
                        log.push(['open', file.path, newTab]);
                    },
                }),
            },
            metadataCache: { getFirstLinkpathDest: () => null, on: () => ({}), offref: () => {} },
            internalPlugins: {
                getPluginById: (id: string) =>
                    id === 'daily-notes'
                        ? dailyNotes
                        : id === 'global-search'
                          ? {
                                enabled: false,
                                instance: { openGlobalSearch: (query: string) => log.push(['search', query]) },
                            }
                          : null,
            },
        };
        return { app, log, folders };
    };
    /** The Daily notes plugin as a mock: its options, and a getDailyNote that makes the note from its template in its folder, as the plugin does. */
    const dailyPlugin = (app: () => any, options: Record<string, string>) => ({
        enabled: true,
        instance: {
            options,
            getDailyNote: async (date: any) =>
                app().vault.create(
                    `${options.folder.replace(/^\/|\/$/g, '')}/${date.format(options.format || 'YYYY-MM-DD')}.md`,
                    `made from ${options.template}`,
                ),
        },
    });
    /** A fixture with the Obsidian package installed over a mock app, its clock reading an instant a test sets. */
    const obsidianFixture = (app: any, instant: Cell<number>) => {
        const f = fixture(),
            pkg = obsidianPackage(app, f.properties, untrusted),
            { property: _property, propertyLocation: _location, ...resources } = pkg.resources!;
        const clock: Resource<{ interval: number }, number> = {
            key: input => String(input.interval),
            open: (_input, sink, lifetime) => instant.read.open(undefined, sink, lifetime),
        };
        installPackage(f.registry, { ...pkg, resources: { ...resources, clock } }, () => () => {});
        return f;
    };
    const withMoment = async (run: () => Promise<void> | void) => {
        const global = globalThis as any,
            before = global.window;
        global.window = { ...before, moment, setTimeout, clearTimeout };
        try {
            await run();
        } finally {
            global.window = before;
        }
    };
    const monthNames = [
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December',
    ];
    /** The calendar of a month: its header, weekday row and 42 day cells. */
    const oldCalendar = (year: number, month: number, today: Date, has: (date: Date) => boolean) => {
        const cells: string[] = [],
            start = new Date(year, month, 1).getDay(),
            days = new Date(year, month + 1, 0).getDate(),
            before = new Date(year, month, 0).getDate();
        for (let i = start - 1; i >= 0; i--)
            cells.push(`<div class="calendar-day calendar-day-other-month">${before - i}</div>`);
        for (let day = 1; day <= days; day++) {
            const classes = ['calendar-day'];
            if (today.getFullYear() === year && today.getMonth() === month && today.getDate() === day)
                classes.push('calendar-day-today');
            if (has(new Date(year, month, day))) classes.push('calendar-day-has-note');
            cells.push(`<div class="${classes.join(' ')}">${day}</div>`);
        }
        for (let day = 1; day <= 42 - start - days; day++)
            cells.push(`<div class="calendar-day calendar-day-other-month">${day}</div>`);
        assert.equal(cells.length, 42);
        return (
            '<div class="calendar-container"><div class="calendar-header"><button class="calendar-nav-button" type="button">‹</button>' +
            `<div class="calendar-month-year">${monthNames[month]} ${year}</div><button class="calendar-nav-button" type="button">›</button></div>` +
            `<div class="calendar-weekdays">${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(name => `<div class="calendar-weekday">${name}</div>`).join('')}</div>` +
            `<div class="calendar-days">${cells.join('')}</div></div>`
        );
    };
    const iso = (date: Date) => moment(date).format('YYYY-MM-DD');
    await test('range, remainder, digits, reversed, records, except, member and sortAscending', () => {
        const call = (name: string, ...args: unknown[]): any => positional((values as Record<string, any>)[name], args);
        assert.deepEqual(
            [call('range', 1, 4), call('range', 3, 3), call('range', 5, 2), call('range', -2, 1)],
            [[1, 2, 3], [], [], [-2, -1, 0]],
        );
        assert.throws(() => call('range', 1.5, 3), /whole numbers/);
        assert.deepEqual([call('remainder', 13, 12), call('remainder', 0, 12), call('remainder', 24, 12)], [1, 0, 0]);
        assert.deepEqual(
            [call('digits', 13, 2, 8), call('digits', 5, 10, 2), call('digits', 123, 10, 2), call('digits', 0, 2, 1)],
            [[0, 0, 0, 0, 1, 1, 0, 1], [0, 5], [1, 2, 3], [0]],
        );
        assert.throws(() => call('digits', -1, 2, 8), /not negative/);
        assert.deepEqual(call('reversed', [1, 2, 3]), [3, 2, 1]);
        assert.deepEqual(call('records', ' sow:Sow:#6a4 , grow: Grow ,pick', ',', ':', 'id', 'title', 'color'), [
            { id: 'sow', title: 'Sow', color: '#6a4' },
            { id: 'grow', title: 'Grow', color: undefined },
            { id: 'pick', title: undefined, color: undefined },
        ]);
        const plots = [
            { name: 'b', stage: 'Seed' },
            { name: 'a', stage: '' },
            { name: 'c' },
            { name: 'd', stage: 'Bloom', bed: { side: 'east' } },
        ];
        assert.deepEqual(
            call('except', plots, 'stage', ['']).map((row: any) => row.name),
            ['b', 'd'],
        );
        assert.deepEqual(
            call('except', plots, 'stage', ['Seed', 'Bloom']).map((row: any) => row.name),
            ['a', 'c'],
        );
        assert.deepEqual(
            [
                call('member', plots[3], 'bed.side'),
                call('member', plots[2], 'bed.side'),
                call('member', plots[0], 'name'),
            ],
            ['east', undefined, 'b'],
        );
        assert.deepEqual(
            call('sortAscending', [{ n: '10' }, { n: '9' }, { n: 'b' }, { n: 'a' }], 'n').map((row: any) => row.n),
            ['9', '10', 'a', 'b'],
        );
    });
    await test('slugged and defaulted answer one more member worked out from each record when read, and leave lazy rows lazy', () => {
        const call = (name: string, ...args: unknown[]): any => positional((values as Record<string, any>)[name], args);
        const reads: string[] = [],
            lazy = new Proxy(
                {},
                {
                    get: (_, key) => {
                        reads.push(String(key));
                        return key === 'stage' ? 'In  Progress' : key === 'title' ? 'Shed' : undefined;
                    },
                },
            );
        const [row] = call(
            'defaulted',
            call('slugged', [lazy], 'column', 'stage'),
            'label',
            ['note.name', 'title', 'name'],
            null,
        ) as any[];
        assert.deepEqual(reads, []);
        assert.deepEqual([row.column, row.label, row.title], ['in-progress', 'Shed', 'Shed']);
        assert.deepEqual(reads, ['stage', 'note', 'title', 'title']);
        const ranked = call(
            'defaulted',
            [{ priority: 3 }, { priority: 0 }, {}, { priority: '' }],
            'rank',
            ['priority'],
            0,
        ) as any[];
        assert.deepEqual(
            ranked.map(entry => entry.rank),
            [3, 0, 0, 0],
        );
        assert.deepEqual(
            call('slugged', [{ s: null }, { s: 'Done' }], 'k', 's').map((entry: any) => entry.k),
            [null, 'done'],
        );
    });
    await test('bits are the same for the same seed, differ by seed, and are each 0 or 1', () => {
        const call = (name: string, ...args: unknown[]): any => positional((values as Record<string, any>)[name], args);
        const draws = Array.from({ length: 50 }, (_, at) => call('bits', 1796000000 + at, 20) as number[]);
        assert.deepEqual(call('bits', 1796000000, 20), draws[0]);
        assert(draws.every(bits => bits.length === 20 && bits.every(bit => bit === 0 || bit === 1)));
        assert.equal(new Set(draws.map(bits => bits.join(''))).size, 50);
        const ones = draws.flat().filter(bit => bit === 1).length;
        assert(ones > 400 && ones < 600, `${ones} ones in 1000 bits`);
    });
    await test('weekday, daysInMonth, monthStart and addMonths read calendar days as local days, through leap years and year ends', () => {
        const call = (name: string, ...args: unknown[]): any => positional((time as Record<string, any>)[name], args);
        assert.deepEqual(
            [
                call('weekday', '2026-12-01'),
                call('weekday', '2028-02-01'),
                call('weekday', '2027-01-01'),
                call('weekday', 'soon'),
            ],
            [2, 2, 5, null],
        );
        assert.deepEqual(
            [
                call('daysInMonth', '2028-02-10'),
                call('daysInMonth', '2026-02-10'),
                call('daysInMonth', '2100-02-01'),
                call('daysInMonth', '2026-12-31'),
            ],
            [29, 28, 28, 31],
        );
        assert.deepEqual(
            [
                call('monthStart', '2026-12-05'),
                call('monthStart', ''),
                call('monthStart', new Date(2027, 0, 31, 23).getTime()),
            ],
            ['2026-12-01', '', '2027-01-01'],
        );
        assert.deepEqual(
            [
                call('addMonths', '2026-12-01', 1),
                call('addMonths', '2027-01-01', -1),
                call('addMonths', '2028-01-31', 1),
                call('addMonths', '2026-01-31', 1),
                call('addMonths', '2026-03-31', -13),
                call('addMonths', 'x', 1),
            ],
            ['2027-01-01', '2026-12-01', '2028-02-29', '2026-02-28', '2025-02-28', ''],
        );
    });
    await test('timeParts reads an instant as the wall clock of a named zone shows it, across a daylight-saving change, and of this device without one', () => {
        const call = (...args: unknown[]) => positional(time.timeParts, args) as Record<string, number>;
        const local = new Date(2026, 6, 4, 0, 30, 9);
        const cases: [number, unknown, number[]][] = [
            [Date.UTC(2026, 2, 8, 6, 59, 59), 'America/New_York', [2026, 3, 8, 1, 59, 59, 0]],
            [Date.UTC(2026, 2, 8, 7, 0, 0), 'America/New_York', [2026, 3, 8, 3, 0, 0, 0]],
            [Date.UTC(2026, 2, 29, 0, 59, 59), 'Europe/London', [2026, 3, 29, 0, 59, 59, 0]],
            [Date.UTC(2026, 2, 29, 1, 0, 0), 'Europe/London', [2026, 3, 29, 2, 0, 0, 0]],
            [Date.UTC(2026, 11, 31, 15, 0, 0), 'Asia/Tokyo', [2027, 1, 1, 0, 0, 0, 5]],
            ...[undefined, null, ''].map((zone): [number, unknown, number[]] => [
                local.getTime(),
                zone,
                [2026, 7, 4, 0, 30, 9, local.getDay()],
            ]),
        ];
        for (const [instant, zone, expected] of cases)
            assert.deepEqual(
                call(instant, zone),
                records(['year', 'month', 'day', 'hour', 'minute', 'second', 'weekday'], [expected])[0],
            );
        assert.throws(() => call(0, 'Mars/Olympus'), RangeError);
    });
    await test('the daily-notes settings are the core plugin options read one way: the folder normalised, the format defaulted, the plugin defaults while it is off', () =>
        withMoment(async () => {
            const answer = (plugin: unknown) => {
                let value: unknown;
                dailyNoteSettings(notesApp([], plugin as any).app).open(
                    {},
                    {
                        ready: v => {
                            value = v;
                        },
                        pending() {},
                        fail(error) {
                            throw error;
                        },
                    },
                    new Lifetime(),
                );
                return value;
            };
            assert.deepEqual(
                answer({
                    enabled: true,
                    instance: { options: { folder: '/Journal//Days/', format: '', template: 'Templates/Day' } },
                }),
                { folder: 'Journal/Days', format: 'YYYY-MM-DD', template: 'Templates/Day' },
            );
            assert.deepEqual(
                answer({ enabled: true, instance: { options: { folder: '/', format: 'YYYY/MM/DD dddd' } } }),
                { folder: '', format: 'YYYY/MM/DD dddd', template: '' },
            );
            assert.deepEqual(answer({ enabled: false, instance: { options: { folder: 'Journal' } } }), {
                folder: '',
                format: 'YYYY-MM-DD',
                template: '',
            });
            assert.deepEqual(answer(null), { folder: '', format: 'YYYY-MM-DD', template: '' });
            assert.equal(
                dailyNotePath({ folder: 'Journal', format: 'GGGG-[W]WW/YYYY-MM-DD ddd', template: '' }, '2027-01-01'),
                'Journal/2026-W53/2027-01-01 Fri.md',
            );
            assert.equal(
                dailyNotePath({ folder: '', format: 'YYYY-MM-DD', template: '' }, '2027-01-01'),
                '2027-01-01.md',
            );
            assert.throws(
                () => dailyNotePath({ folder: '', format: 'YYYY', template: '' }, '2027-02-30'),
                /No calendar day/,
            );
        }));
    await test("openDailyNote opens a day's note, or makes it first in folders it creates: by the plugin from its template, or empty while the plugin is off", () =>
        withMoment(async () => {
            let mock: ReturnType<typeof notesApp>;
            mock = notesApp(
                ['Journal/2026/12/2026-12-04 Fri.md'],
                dailyPlugin(() => mock.app, {
                    folder: 'Journal',
                    format: 'YYYY/MM/YYYY-MM-DD ddd',
                    template: 'Templates/Day',
                }),
            );
            const open = openDailyNote(mock.app),
                context = { event: {} };
            await open({ date: '2026-12-04', newTab: true }, context);
            await open({ date: '2026-12-07' }, context);
            assert.deepEqual(mock.log, [
                ['open', 'Journal/2026/12/2026-12-04 Fri.md', true],
                ['folder', 'Journal/2026/12'],
                ['create', 'Journal/2026/12/2026-12-07 Mon.md', 'made from Templates/Day'],
                ['open', 'Journal/2026/12/2026-12-07 Mon.md', false],
            ]);
            const off = notesApp([], { enabled: false, instance: { options: { folder: 'Journal' } } });
            await openDailyNote(off.app)({ date: '2026-12-07' }, context);
            assert.deepEqual(off.log, [
                ['create', '2026-12-07.md', ''],
                ['open', '2026-12-07.md', false],
            ]);
            await assert.rejects(Promise.resolve(open({ date: 7 }, context)), /calendar day/);
        }));
    await test('calendar draws its DOM for a month starting midweek, a leap February and a year end, marking today and the days with a note', () =>
        withMoment(async () => {
            const notes = [
                'Journal/2026-12-01.md',
                'Journal/2026-12-04.md',
                'Journal/2027-01-02.md',
                'Journal/2028-02-29.md',
            ];
            let mock: ReturnType<typeof notesApp>;
            mock = notesApp(
                notes,
                dailyPlugin(() => mock.app, { folder: 'Journal', format: 'YYYY-MM-DD', template: '' }),
            );
            const has = (date: Date) => notes.includes(`Journal/${iso(date)}.md`),
                today = new Date(2026, 11, 5, 10, 30),
                instant = new Cell(today.getTime());
            const f = obsidianFixture(mock.app, instant),
                { el } = mounted(f, '<calendar/>');
            await settle();
            assert.equal(el.innerHTML, oldCalendar(2026, 11, today, has));
            const [previous, next] = el.elements().filter(node => node.localName === 'button');
            next.dispatch('click');
            await settle();
            assert.equal(el.innerHTML, oldCalendar(2027, 0, today, has));
            previous.dispatch('click');
            previous.dispatch('click');
            await settle();
            assert.equal(el.innerHTML, oldCalendar(2026, 10, today, has));
            f.dispose();
            const leap = new Date(2028, 1, 29, 8),
                g = obsidianFixture(mock.app, new Cell(leap.getTime())),
                { el: february } = mounted(g, '<calendar/>');
            await settle();
            assert.equal(february.innerHTML, oldCalendar(2028, 1, leap, has));
            assert.equal(new Date(2028, 1, 1).getDay(), 2);
            g.dispose();
        }));
    await test('calendar follows the clock for today, opens a day with a note, middle-clicks one into a new tab, and makes a missing daily note', () =>
        withMoment(async () => {
            let mock: ReturnType<typeof notesApp>;
            mock = notesApp(
                ['Journal/2026-12-04.md'],
                dailyPlugin(() => mock.app, { folder: 'Journal', format: 'YYYY-MM-DD', template: 'Templates/Day' }),
            );
            const instant = new Cell(new Date(2026, 11, 5, 23, 59).getTime()),
                f = obsidianFixture(mock.app, instant),
                { el } = mounted(f, '<calendar/>');
            await settle();
            const day = (n: number) =>
                el.elements().filter(node => {
                    const names = (node.getAttribute('class') ?? '').split(' ');
                    return names[0] === 'calendar-day' && !names.includes('calendar-day-other-month');
                })[n - 1];
            assert.equal(day(5).getAttribute('class'), 'calendar-day calendar-day-today');
            instant.set(new Date(2026, 11, 6).getTime());
            await settle();
            assert.deepEqual(
                [day(5).getAttribute('class'), day(6).getAttribute('class')],
                ['calendar-day', 'calendar-day calendar-day-today'],
            );
            day(4).dispatch('click');
            day(4).dispatch('auxclick', { button: 1 });
            day(9).dispatch('auxclick', { button: 1 });
            day(4).dispatch('auxclick', { button: 2 });
            await settle();
            assert.deepEqual(mock.log, [
                ['open', 'Journal/2026-12-04.md', false],
                ['open', 'Journal/2026-12-04.md', true],
            ]);
            mock.log.length = 0;
            day(9).dispatch('click');
            await settle();
            assert.deepEqual(mock.log, [
                ['folder', 'Journal'],
                ['create', 'Journal/2026-12-09.md', 'made from Templates/Day'],
                ['open', 'Journal/2026-12-09.md', false],
            ]);
            assert.equal(day(9).getAttribute('class'), 'calendar-day calendar-day-has-note');
            f.dispose();
        }));
    /** The clock's analog face for a time of day. */
    const oldFace = (
        size: number,
        hours: number,
        minutes: number,
        seconds: number,
        showSeconds: boolean,
        border: string,
        background: string,
    ) => {
        const center = size / 2,
            radius = center - 20,
            parts: string[] = [];
        for (let i = 1; i <= 12; i++) {
            const angle = ((i * 30 - 90) * Math.PI) / 180,
                x = center + (radius - 15) * Math.cos(angle),
                y = center + (radius - 15) * Math.sin(angle);
            parts.push(
                `<text x="${x}" y="${y + 5}" text-anchor="middle" fill="var(--text-normal)" font-size="14">${i}</text>`,
            );
        }
        for (let i = 0; i < 12; i++) {
            const angle = (i * 30 * Math.PI) / 180;
            parts.push(
                `<line x1="${center + (radius - 5) * Math.cos(angle)}" y1="${center + (radius - 5) * Math.sin(angle)}" x2="${center + radius * Math.cos(angle)}" y2="${center + radius * Math.sin(angle)}" stroke="var(--text-normal)" stroke-width="2"></line>`,
            );
        }
        const hand = (stroke: string, width: number, length: number, angle: number) =>
            `<line x1="${center}" y1="${center}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" x2="${center + radius * length * Math.cos(angle)}" y2="${center + radius * length * Math.sin(angle)}"></line>`;
        parts.push(
            hand('var(--text-normal)', 4, 0.5, ((hours * 30 + minutes * 0.5 - 90) * Math.PI) / 180),
            hand('var(--text-normal)', 2, 0.8, ((minutes * 6 - 90) * Math.PI) / 180),
        );
        if (showSeconds) parts.push(hand('var(--text-accent)', 1, 0.9, ((seconds * 6 - 90) * Math.PI) / 180));
        parts.push(`<circle cx="${center}" cy="${center}" r="4" fill="var(--text-normal)"></circle>`);
        return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="border-radius: 50%; max-width: 100%; height: auto; aspect-ratio: 1 / 1; border: ${border}; background: ${background}">${parts.join('')}</svg>`;
    };
    const clockBlock = async (markup: string, at: number) => {
        const f = obsidianFixture(notesApp([]).app, new Cell(at)),
            { el } = mounted(f, markup);
        await settle();
        return { html: el.innerHTML, host: el.getAttribute('class'), f };
    };
    await test('clock draws each variant at a fixed instant: digital text and analog face on the block, binary rows and matrix noise', async () => {
        const at = new Date(2026, 11, 5, 9, 5, 3).getTime(),
            text = (options: Intl.DateTimeFormatOptions) =>
                new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', ...options });
        const digital = await clockBlock('<clock/>', at);
        assert.deepEqual([digital.host, digital.html], ['clock-container clock-digital', '09:05:03 AM']);
        assert.equal(digital.html, text({ second: '2-digit', hour12: true }).replace(/ /g, ' '));
        const plain = await clockBlock('<clock type="unknown" format="24" showSeconds={false} showDate={true}/>', at);
        assert.equal(plain.html, `${new Date(at).toLocaleDateString('en-US')} | ${text({ hour12: false })}`);
        const analog = await clockBlock(
            '<clock type="analog" size={150} border="1px dashed red" background="" background-color="ivory"/>',
            at,
        );
        assert.deepEqual(
            [analog.host, analog.html],
            ['clock-container', oldFace(150, 9, 5, 3, true, '1px dashed red', 'ivory')],
        );
        const bare = await clockBlock('<clock type="analog" showSeconds={false}/>', at);
        assert.equal(
            bare.html,
            oldFace(200, 9, 5, 3, false, '2px solid var(--text-normal)', 'var(--background-primary)'),
        );
        const binary = await clockBlock('<clock type="binary"/>', new Date(2026, 11, 5, 13, 5, 42).getTime());
        const bits = (value: number) =>
            value
                .toString(2)
                .padStart(8, '0')
                .split('')
                .map(
                    bit =>
                        `<span style="color: ${bit === '1' ? 'var(--text-accent)' : 'var(--text-muted)'}; font-weight: bold;">${bit}</span>`,
                )
                .join('');
        assert.deepEqual(
            [binary.host, binary.html],
            [
                'clock-container clock-binary',
                `<div>H: ${bits(1)}</div><div>M: ${bits(5)}</div><div>S: ${bits(42)}</div>`,
            ],
        );
        const binary24 = await clockBlock(
            '<clock type="binary" format="24" showSeconds={false}/>',
            new Date(2026, 11, 5, 0, 7, 0).getTime(),
        );
        assert.equal(binary24.html, `<div>H: ${bits(0)}</div><div>M: ${bits(7)}</div>`);
        const matrix = await clockBlock('<clock type="matrix"/>', at),
            again = await clockBlock('<clock type="matrix"/>', at + 999),
            later = await clockBlock('<clock type="matrix"/>', at + 1000);
        const [, noise, shown, reversed] =
            /^<div style="opacity: 0.3; font-size: 0.8em;">([01 ]{39})<\/div><div style="text-shadow: 0 0 10px #00ff00;">(.*)<\/div><div style="opacity: 0.3; font-size: 0.8em;">([01 ]{39})<\/div>$/.exec(
                matrix.html,
            )!;
        assert.deepEqual(
            [matrix.host, shown, reversed, again.html],
            ['clock-container clock-matrix', '09:05:03 AM', noise.split('').reverse().join(''), matrix.html],
        );
        assert.notEqual(later.html.slice(0, 80), matrix.html.slice(0, 80));
        for (const block of [digital, plain, analog, bare, binary, binary24, matrix, again, later]) block.f.dispose();
    });
    await test('clock shows every variant in a named zone, ticks with the clock, and reads the zone of this device when none is named', async () => {
        const at = Date.UTC(2026, 11, 4, 23, 5, 3),
            zone = 'Asia/Tokyo';
        const digital = await clockBlock(`<clock timezone="${zone}" showDate={true}/>`, at);
        assert.equal(
            digital.html,
            `${new Date(at).toLocaleDateString('en-US', { timeZone: zone })} | ${new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: zone })}`,
        );
        assert.equal(digital.html, '12/5/2026 | 08:05:03 AM');
        const analog = await clockBlock(`<clock type="analog" timezone="${zone}"/>`, at);
        assert.equal(
            analog.html,
            oldFace(200, 8, 5, 3, true, '2px solid var(--text-normal)', 'var(--background-primary)'),
        );
        const binary = await clockBlock(`<clock type="binary" timezone="${zone}" format="24"/>`, at);
        assert(binary.html.startsWith('<div>H: <span style="color: var(--text-muted); font-weight: bold;">0</span>'));
        assert.equal(
            (binary.html.match(/>[01]</g) ?? [])
                .map(bit => bit[1])
                .join('')
                .slice(0, 8),
            '00001000',
        );
        const matrix = await clockBlock(`<clock type="matrix" timezone="${zone}" format="24"/>`, at);
        assert(matrix.html.includes('<div style="text-shadow: 0 0 10px #00ff00;">08:05:03</div>'));
        const instant = new Cell(new Date(2026, 11, 5, 23, 59, 59).getTime()),
            f = obsidianFixture(notesApp([]).app, instant),
            { el } = mounted(f, '<clock/>');
        await settle();
        assert.equal(el.innerHTML, '11:59:59 PM');
        instant.set(instant.value + 1000);
        await settle();
        assert.equal(el.innerHTML, '12:00:00 AM');
        for (const block of [digital, analog, binary, matrix]) block.f.dispose();
        f.dispose();
    });
    await test('an event names whether its related target is inside the element: a dragleave into a child, out of it, or out of the window', async () => {
        const f = fixture(),
            seen: unknown[] = [];
        f.registry.commands.set('vault/record', args => {
            seen.push(args.inside);
        });
        const { el, doc } = mounted(
            f,
            '<html:div><On event="dragleave"><Invoke command="record" inside={event.relatedInside}/></On><html:span/></html:div>',
        );
        await settle();
        const [column, child] = el.elements();
        column.dispatch('dragleave', { relatedTarget: child });
        column.dispatch('dragleave', { relatedTarget: column });
        column.dispatch('dragleave', { relatedTarget: doc.createElement('div') });
        column.dispatch('dragleave', { relatedTarget: null });
        column.dispatch('dragleave');
        await settle();
        assert.deepEqual(seen, [true, true, false, false, false]);
        f.dispose();
    });
    /** Kanban cards of rows: the DOM of each, given what it shows. */
    const kanbanCard = (
        path: string,
        title: string,
        {
            priority,
            description,
            tags = '',
            due = '',
            cover = '',
        }: { priority?: number; description?: string; tags?: string; due?: string; cover?: string } = {},
    ) =>
        `<div class="kanban-card${cover ? ' has-cover' : ''}" draggable="true" data-path="${path}">${cover ? `<div class="kanban-card-cover" style="background-image: url('${cover}')"></div>` : ''}<div class="kanban-card-content"><div class="kanban-card-header">` +
        `<div class="kanban-card-title"><a class="internal-link" href="${path}">${title}</a></div>${priority === undefined ? '' : `<span class="kanban-card-priority">${priority}</span>`}</div>` +
        `${description ? `<p class="kanban-card-description">${description}</p>` : ''}<div class="kanban-card-footer">${tags}${due}</div></div></div>`;
    const kanbanColumn = (
        id: string,
        title: string,
        color: string | null,
        count: number | null,
        cards: string,
        over = false,
    ) =>
        `<div class="kanban-column${over ? ' drag-over' : ''}" data-column-id="${id}"><div class="kanban-column-header">${color ? `<span class="kanban-column-indicator" style="background-color: ${color}"></span>` : ''}` +
        `<span class="kanban-column-title">${title}</span>${count === null ? '' : `<span class="c-pill kanban-column-count">${count}</span>`}</div><div class="kanban-column-content">${cards}</div></div>`;
    const tagList = (names: string[], more = 0) =>
        `<div class="kanban-card-tags">${names.map(name => `<a class="tag" href="#${name}">#${name}</a>`).join('')}${more ? `<span class="tag">+${more}</span>` : ''}</div>`;
    const chores = () => [
        {
            path: 'Chores/Sweep.md',
            name: 'Sweep',
            mtime: 3,
            status: 'To Do',
            priority: 2,
            tags: ['home', 'weekly', 'floor', 'dust'],
            description: 'Porch and steps',
            dueDate: '2031-03-03',
        },
        {
            path: 'Chores/Paint.md',
            name: 'Paint',
            title: 'Paint the shed',
            mtime: 5,
            status: 'in   progress',
            tags: [],
            dueDate: '2031-03-01',
            cover: 'app://paint.png',
        },
        { path: 'Chores/Rake.md', name: 'Rake', mtime: 1, status: 'Blocked', priority: 5, tags: ['yard'] },
        { path: 'Chores/Mow.md', name: 'Mow', mtime: 4, status: 'done', priority: 1, dueDate: '2031-03-20' },
        { path: 'Chores/Idle.md', name: 'Idle', mtime: 2, priority: 9 },
    ];
    const kanbanFixture = (rows: Cell<Record<string, unknown>[]>) => {
        const mock = notesApp([]),
            f = obsidianFixture(mock.app, new Cell(new Date(2031, 2, 2).getTime()));
        f.registry.functions.set(
            'obsidian/image',
            pure(['value', 'sourcePath'], ({ value }) => (value == null ? null : String(value))),
        );
        f.registry.resources.set('vault/chores', rows.read);
        return { f, mock };
    };
    await test('kanban draws its board: the default columns, cards by status with unknown ones in the first column, sorted by priority, a missing one as 0', () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>(chores()),
                { f } = kanbanFixture(rows),
                { el } = mounted(f, '<Read name="rows" from="chores"/><kanban items={rows}/>');
            await settle();
            const sweep = kanbanCard('Chores/Sweep.md', 'Sweep', {
                priority: 2,
                description: 'Porch and steps',
                tags: tagList(['home', 'weekly', 'floor'], 1),
                due: '<span class="kanban-card-due soon">Mar 3</span>',
            });
            const rake = kanbanCard('Chores/Rake.md', 'Rake', { priority: 5, tags: tagList(['yard']) });
            const paint = kanbanCard('Chores/Paint.md', 'Paint the shed', {
                due: '<span class="kanban-card-due overdue">Mar 1</span>',
            });
            const mow = kanbanCard('Chores/Mow.md', 'Mow', {
                priority: 1,
                due: '<span class="kanban-card-due">Mar 20</span>',
            });
            assert.equal(
                el.innerHTML,
                '<div class="kanban-wrapper"><div class="kanban-board">' +
                    kanbanColumn('todo', 'To Do', 'var(--text-error)', 2, rake + sweep) +
                    kanbanColumn('in-progress', 'In Progress', 'var(--text-warning)', 1, paint) +
                    kanbanColumn('done', 'Done', 'var(--text-success)', 1, mow) +
                    '</div></div>',
            );
            rows.set([{ path: 'Chores/Idle.md', name: 'Idle' }]);
            await settle();
            assert.equal(
                el.innerHTML,
                '<div class="kanban-wrapper"><div class="kanban-board"><div class="kanban-empty">No items found. Add notes with a status property to see them here.</div></div></div>',
            );
            f.dispose();
        }));
    await test('kanban given a folder or a query instead of items draws the board of the notes it reads, and an empty board given neither', () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>(chores()),
                { f } = kanbanFixture(rows),
                queries = folderSource(f, 'Chores', rows);
            const listed = mounted(f, '<Read name="rows" from="chores"/><kanban items={rows}/>').el,
                folder = mounted(f, '<kanban source=" Chores "/>').el,
                query = mounted(f, '<kanban source="file.hasTag(&quot;chore&quot;)"/>').el,
                neither = mounted(f, '<kanban/>').el;
            await settle();
            assert.deepEqual(queries, ['file.inFolder("Chores")', 'file.hasTag("chore")']);
            assert.deepEqual([folder.innerHTML, query.innerHTML], [listed.innerHTML, listed.innerHTML]);
            assert.match(listed.innerHTML, /data-path="Chores\/Sweep.md"/);
            assert.equal(
                neither.innerHTML,
                '<div class="kanban-wrapper"><div class="kanban-board"><div class="kanban-empty">No items found. Add notes with a status property to see them here.</div></div></div>',
            );
            f.dispose();
        }));
    await test('cards over a folder or stored rows draw what the tile, row and panel bricks draw by default: newest first, titled, covered, tiles capped at 14, a filter bar on request', () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>(
                    Array.from({ length: 16 }, (_, i) => ({
                        path: `Shelf/B${i}.md`,
                        name: `B${i}`,
                        mtime: (i * 7) % 16,
                        ...(i % 2 ? { title: `Book ${i}`, cover: `app://${i}.jpg` } : {}),
                    })),
                ),
                { f } = kanbanFixture(rows),
                queries = folderSource(f, 'Shelf', rows);
            const bricks = (cards: string, card: string, count: number) =>
                `<Read name="rows" from="chores"/><${cards} items={take(sortDescending(rows, "mtime"), ${count})}>` +
                `<${card} path={row.path} title={row.title ?? row.name} cover={row.cover}/></${cards}>`;
            const pairs = [
                ['<cards source="Shelf"/>', bricks('tile-cards', 'tile-card', 14)],
                ['<Read name="rows" from="chores"/><cards source={rows}/>', bricks('tile-cards', 'tile-card', 14)],
                ['<cards source="Shelf" layout="row"/>', bricks('row-cards', 'row-card', 16)],
                ['<cards source="Shelf" layout="panel" limit={3}/>', bricks('panel-cards', 'panel-card', 3)],
            ].map(([cards, written]) => [mounted(f, cards).el, mounted(f, written).el]);
            const filtered = mounted(f, '<cards source="Shelf" layout="row" showFilter={true}/>').el;
            await settle();
            for (const [cards, written] of pairs) assert.deepEqual([cards.innerHTML, cards.innerHTML === ''], [written.innerHTML, false]);
            const tiles = pairs[0][0];
            assert.deepEqual(
                [byClass(tiles, 'shelf-card').length, byClass(tiles, 'shelf-card-title')[0].innerHTML, byClass(tiles, 'shelf-card-cover')[0].getAttribute('src')],
                [14, 'Book 9', 'app://9.jpg'],
            );
            assert.deepEqual(
                [byClass(filtered, 'c-cards-controls').length, byClass(filtered, 'c-row-card').length],
                [1, 16],
            );
            assert.deepEqual([...new Set(queries)], ['file.inFolder("Shelf")']);
            f.dispose();
        }));
    await test('kanban parses id:Title:color columns, sorts by name, due date or mtime, caps each column, and hides what its arguments turn off', () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>([
                    ...chores(),
                    { path: 'Chores/Weed.md', name: 'Weed', mtime: 6, status: 'later', dueDate: '2031-02-01' },
                ]),
                { f } = kanbanFixture(rows);
            const board = (args: string) =>
                mounted(f, `<Read name="rows" from="chores"/><kanban items={rows} ${args}/>`).el;
            const named = board(
                'columns=" later:Later:#c33 , in-progress , blocked:: " sortBy="name" limit={2} showCount={false} scrollable={false} showCover={true} showTags={false} showDescription={false} showPriority={false} showDueDate={false}',
            );
            await settle();
            const plain = (path: string, title: string, cover = '') => kanbanCard(path, title, { cover });
            assert.equal(
                named.innerHTML,
                '<div class="kanban-wrapper kanban-no-scroll"><div class="kanban-board">' +
                    kanbanColumn(
                        'later',
                        'Later',
                        '#c33',
                        null,
                        plain('Chores/Mow.md', 'Mow') + plain('Chores/Sweep.md', 'Sweep'),
                    ) +
                    kanbanColumn(
                        'in-progress',
                        'In progress',
                        null,
                        null,
                        plain('Chores/Paint.md', 'Paint the shed', 'app://paint.png'),
                    ) +
                    kanbanColumn('blocked', 'Blocked', null, null, plain('Chores/Rake.md', 'Rake')) +
                    '</div></div>',
            );
            const order = (el: any, id: string) =>
                el
                    .elements()
                    .filter((node: any) => node.getAttribute('data-column-id') === id)[0]
                    .elements()
                    .filter((node: any) => node.getAttribute('data-path'))
                    .map((node: any) => node.getAttribute('data-path').slice(7, -3));
            const due = board('sortBy="dueDate"'),
                recent = board('sortBy="mtime"'),
                capped = board('limit={1}');
            await settle();
            assert.deepEqual(
                [order(due, 'todo'), order(recent, 'todo'), order(capped, 'todo')],
                [['Weed', 'Sweep', 'Rake'], ['Weed', 'Sweep', 'Rake'], ['Rake']],
            );
            assert(capped.innerHTML.includes('<span class="c-pill kanban-column-count">1</span>'));
            f.dispose();
        }));
    await test("kanban opens a card's note on click and middle press, and a tag click opens the search for that tag", () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>(chores()),
                { f, mock } = kanbanFixture(rows);
            f.registry.commands.set('obsidian/open', args => {
                mock.log.push(['open', args.path, args.newTab === true]);
            });
            const { el } = mounted(f, '<Read name="rows" from="chores"/><kanban items={rows}/>');
            await settle();
            const card = (path: string) => el.elements().find(node => node.getAttribute('data-path') === path)!;
            card('Chores/Rake.md').dispatch('click');
            card('Chores/Mow.md').dispatch('click', { ctrlKey: true });
            card('Chores/Sweep.md').dispatch('mousedown', { button: 1 });
            card('Chores/Sweep.md').dispatch('mousedown', { button: 0 });
            card('Chores/Sweep.md')
                .elements()
                .filter(node => node.localName === 'a' && node.getAttribute('class') === 'tag')[1]
                .dispatch('click');
            await settle();
            assert.deepEqual(mock.log, [
                ['open', 'Chores/Rake.md', false],
                ['open', 'Chores/Mow.md', true],
                ['open', 'Chores/Sweep.md', true],
                ['search', 'tag:#weekly'],
            ]);
            f.dispose();
        }));
    await test("a kanban drop writes the column into the status of the dragged card's note, highlights the column it is over, and both counts follow the data", () =>
        withMoment(async () => {
            const rows = new Cell<Record<string, unknown>[]>(chores()),
                { f } = kanbanFixture(rows);
            f.frontmatter['Chores/Sweep.md'] = { status: 'To Do' };
            const { el } = mounted(f, '<Read name="rows" from="chores"/><kanban items={rows}/>');
            await settle();
            const column = (id: string) => el.elements().find(node => node.getAttribute('data-column-id') === id)!;
            const card = (path: string) => el.elements().find(node => node.getAttribute('data-path') === path)!;
            const counts = () =>
                el
                    .elements()
                    .filter(node => node.getAttribute('class') === 'c-pill kanban-column-count')
                    .map(node => node.innerHTML);
            card('Chores/Sweep.md').dispatch('dragstart');
            await settle();
            assert.equal(card('Chores/Sweep.md').getAttribute('class'), 'kanban-card dragging');
            column('done').dispatch('dragover');
            column('done').dispatch('dragover');
            await settle();
            assert.equal(column('done').getAttribute('class'), 'kanban-column drag-over');
            column('done').dispatch('dragleave', { relatedTarget: card('Chores/Mow.md') });
            await settle();
            assert.equal(column('done').getAttribute('class'), 'kanban-column drag-over');
            column('done').dispatch('dragleave', { relatedTarget: column('todo') });
            await settle();
            assert.equal(column('done').getAttribute('class'), 'kanban-column');
            column('done').dispatch('dragover');
            column('done').dispatch('drop');
            card('Chores/Sweep.md').dispatch('dragend');
            await settle();
            assert.equal(f.locations.get('Chores/Sweep.md#status')!.value, 'done');
            assert.deepEqual(
                [column('done').getAttribute('class'), card('Chores/Sweep.md').getAttribute('class')],
                ['kanban-column', 'kanban-card'],
            );
            rows.set(rows.value.map(row => (row.path === 'Chores/Sweep.md' ? { ...row, status: 'done' } : row)));
            await settle();
            assert.deepEqual(counts(), ['1', '1', '2']);
            assert.equal(
                column('done')
                    .elements()
                    .filter(node => node.getAttribute('data-path'))
                    .map(node => node.getAttribute('data-path'))
                    .join(),
                'Chores/Sweep.md,Chores/Mow.md',
            );
            card('Chores/Mow.md').dispatch('dragstart');
            await settle();
            column('done').dispatch('dragover');
            column('done').dispatch('drop');
            await settle();
            assert.equal(f.locations.get('Chores/Mow.md#status')!.value, null);
            f.dispose();
        }));
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
