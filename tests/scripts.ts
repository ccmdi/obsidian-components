import { strict as assert } from 'assert';
import { Events } from './fixtures';
import { Cell } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { pure } from '../src/markup/pure';
import { NodeDriver } from '../src/markup/view/model';
import { Scripts } from '../src/markup/adapters/obsidian/scripts';
import { ScriptHost, scriptElement } from '../src/markup/adapters/obsidian/script';
import { markdownElement, markdownForm } from '../src/markup/adapters/obsidian/markdown';
import { embedTargets, noteBody, NoteLink, noteLink, noteSection } from '../src/markup/adapters/obsidian/notes';
import { TFile } from './mocks/obsidian';
import { blockElement } from './dom';
import { harness } from './views';

type Test = (name: string, run: () => void | Promise<void>) => Promise<void>;
const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0));
};
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Lets microtasks run, no timer firing meanwhile. */
const ticks = async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
};

/** Scripts that may not run: what the Obsidian package is made with where no test runs one. */
export const untrusted: ScriptHost = {
    trusted: () => false,
    scope: () => {
        throw new Error('An untrusted script has no scope');
    },
};

/** A MutationObserver that sees no change, for the length of a test. */
async function quietObserver(run: () => Promise<void>): Promise<void> {
    const global = globalThis as { MutationObserver?: unknown },
        before = global.MutationObserver;
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
    };
    try {
        await run();
    } finally {
        global.MutationObserver = before;
    }
}

/** The script element over a host whose api records what a script hands it and counts its runs, mounting scripts for `Notes/Here.md`. */
function scriptHarness() {
    const h = harness(),
        events: unknown[] = [],
        loads: [string, unknown][] = [],
        notifiers = new Set<() => void>(),
        app = { vault: {} };
    let trusted = true,
        runs = 0;
    const host: ScriptHost = {
        trusted: () => trusted,
        scope: (scoped, sourcePath, run) => {
            events.push(['scope', sourcePath]);
            run.own(() => events.push('released'));
            return {
                ctx: { sourcePath } as never,
                api: {
                    record: (value: unknown) => events.push(value),
                    run: ++runs,
                    app: scoped,
                    signal: (notify: () => void) => {
                        notifiers.add(notify);
                        return () => notifiers.delete(notify);
                    },
                },
            };
        },
    };
    const scripts = {
        load: (url: string, doc: unknown) => {
            loads.push([url, doc]);
            return Promise.resolve();
        },
    } as unknown as Scripts;
    h.element('obsidian/script', scriptElement(app as never, scripts, host));
    const mount = (code: string, label = '') =>
        h.mount(
            `<obsidian:script source={host.path}><![${label}[\n${code}\n]${label}]></obsidian:script>`,
            'Notes/Here.md',
        );
    return {
        ...h,
        events,
        loads,
        notifiers,
        app,
        mount,
        trust: (on: boolean) => {
            trusted = on;
        },
    };
}
const bold =
    "const b = el.ownerDocument.createElement('b'); b.append(el.ownerDocument.createTextNode('drawn')); el.append(b);";

/** A vault of notes by path, headings read from their `#` lines, announcing an edit as the metadata cache does. */
function notesVault(initial: Record<string, string>) {
    const texts = new Map(Object.entries(initial)),
        files = new Map<string, TFile>(),
        listeners = new Events();
    const file = (path: string) => {
        let found = files.get(path);
        if (!found) {
            found = new TFile();
            found.path = path;
            found.basename = path.split('/').pop()!.replace(/\.md$/, '');
            found.extension = path.endsWith('.md') ? 'md' : '';
            files.set(path, found);
        }
        return found;
    };
    const { on, offref, emit } = listeners;
    const app: any = {
        vault: {
            getAbstractFileByPath: (path: string) => (texts.has(path) ? file(path) : null),
            getMarkdownFiles: () => [...texts.keys()].filter(path => path.endsWith('.md')).map(file),
            cachedRead: async (note: TFile) => texts.get(note.path)!,
            on,
            offref,
        },
        metadataCache: {
            on,
            offref,
            getFileCache: (note: TFile) => ({
                headings: (texts.get(note.path) ?? '').split('\n').flatMap((line, at) => {
                    const heading = /^(#+)\s+(.*)$/.exec(line);
                    return heading
                        ? [{ level: heading[1].length, heading: heading[2], position: { start: { line: at } } }]
                        : [];
                }),
            }),
        },
    };
    return {
        app,
        listeners,
        edit: (path: string, text: string) => {
            texts.set(path, text);
            emit('changed', file(path));
        },
        rename: (from: string, to: string) => {
            texts.set(to, texts.get(from)!);
            texts.delete(from);
            files.delete(from);
            emit('rename', file(to), from);
        },
    };
}
const links = (app: unknown, target: string) => {
    const answers: NoteLink[] = [],
        lifetime = new Lifetime();
    noteLink(app as never).open(
        { target },
        {
            ready: value => answers.push(value),
            pending: () => {},
            fail: error => {
                throw error;
            },
        },
        lifetime,
    );
    return { answers, lifetime };
};

export async function scriptViews(test: Test): Promise<void> {
    await test('a verbatim Arg takes its call children as the text they spell: a raw section as written, plain text decoded, an attribute string as it is', async () => {
        const h = harness(),
            texts: unknown[] = [];
        const code: NodeDriver = {
            args: { content: { type: 'verbatim', required: true, params: {} } },
            make: (props, _owner, doc) => {
                texts.push(props.content);
                const pre = doc.createElement('pre');
                pre.append(doc.createTextNode(String(props.content)));
                return { node: pre };
            },
        };
        h.element('vault/code', code);
        h.mount(
            '<code><![[\nif (a < b && c > {d}) "&amp;" <!-- e --> ]] >\n]]></code><code>plain &amp; text</code><code content="as an attribute"/><code><![[   ]]></code>',
        );
        await settle();
        assert.deepEqual(texts, [
            'if (a < b && c > {d}) "&amp;" <!-- e --> ]] >',
            'plain & text',
            'as an attribute',
            '   ',
        ]);
        h.registry.install(
            {
                path: 'Code.component',
                text: '<Component name="listing"><Arg name="content" type="verbatim" required={true}/><html:pre>{args.content}</html:pre></Component>',
            },
            'vault',
        );
        const { el } = h.mount('<listing><![x[ ]]> {kept} ]x]></listing>');
        await settle();
        assert.equal(el.innerHTML, '<pre> ]]> {kept} </pre>');
        h.dispose();
    });
    await test('a verbatim Arg refuses children that are not text alone', async () => {
        const h = harness();
        h.element('vault/code', {
            args: { content: { type: 'verbatim', required: true, params: {} } },
            make: () => ({ node: null }),
        });
        for (const markup of [
            '<code>{1 + 1}</code>',
            '<code>a <html:b>b</html:b></code>',
            '<code><![[a]]>{x}</code>',
        ]) {
            const { el } = h.mount(markup);
            await settle();
            assert.match(el.innerHTML, /vault\/code\.content takes text as its children/, markup);
        }
        h.dispose();
    });
    await test('a script runs with its names: its call element as el, a tracked app, ctx for its note, the api and obsidian', async () => {
        const s = scriptHarness(),
            { el } = s.mount('api.record([app, el, ctx.sourcePath, Object.keys(api).sort(), typeof obsidian.TFile]);');
        await settle();
        const [scope, [app, element, sourcePath, names, tfile]] = s.events as [
            unknown,
            [object, unknown, string, string[], string],
        ];
        assert.deepEqual(scope, ['scope', 'Notes/Here.md']);
        assert.equal(Object.getPrototypeOf(app), s.app);
        assert.deepEqual(
            [element === el, sourcePath, names, tfile],
            [
                true,
                'Notes/Here.md',
                ['app', 'cleanup', 'loadScript', 'record', 'refresh', 'run', 'signal', 'watch'],
                'function',
            ],
        );
        s.dispose();
    });
    await test('a script draws into the element its call renders in, and its drawing and cleanups go with the element', async () => {
        const s = scriptHarness(),
            { el, scope } = s.mount(`el.classList.add('drawn'); ${bold} api.cleanup(() => api.record('cleaned'));`);
        await settle();
        assert.deepEqual([el.innerHTML, el.getAttribute('class')], ['<b>drawn</b>', 'drawn']);
        scope.dispose();
        assert.deepEqual(s.events.slice(1), ['cleaned', 'released']);
        assert.equal(el.innerHTML, '');
        s.dispose();
    });
    await test('a watched signal and a refresh run a script again, the last run, its watches and its drawing going first', async () => {
        const s = scriptHarness(),
            { el } =
                s.mount(`api.record('run ' + api.run); ${bold} api.watch('tick', api.signal); api.watch('tick', api.signal);
api.cleanup(() => api.record('cleanup ' + api.run)); if (api.run === 1) api.refresh();`);
        await settle();
        assert.deepEqual(
            s.events.filter(event => typeof event === 'string'),
            ['run 1', 'cleanup 1', 'released', 'run 2'],
        );
        assert.deepEqual([el.innerHTML, s.notifiers.size], ['<b>drawn</b>', 1]);
        [...s.notifiers][0]();
        await settle();
        assert.deepEqual(s.events.filter(event => typeof event === 'string').slice(4), [
            'cleanup 2',
            'released',
            'run 3',
        ]);
        assert.deepEqual([el.innerHTML, s.notifiers.size], ['<b>drawn</b>', 1]);
        s.dispose();
        assert.equal(s.notifiers.size, 0);
    });
    await test('a script that throws shows its error after what it drew; so does one that does not parse', async () => {
        const s = scriptHarness(),
            thrown = s.mount(`${bold} throw new Error('no such thing');`),
            unparsed = s.mount('if (');
        await settle();
        assert.equal(
            thrown.el.innerHTML,
            '<b>drawn</b><div class="script-error"><strong>script error: </strong>no such thing</div>',
        );
        assert.match(
            unparsed.el.innerHTML,
            /^<div class="script-error"><strong>script error: <\/strong>Unexpected token '}'<\/div>$/,
        );
        s.dispose();
    });
    await test('a script made while scripts are untrusted runs nothing and draws nothing; one made once they are trusted runs', async () => {
        const s = scriptHarness();
        s.trust(false);
        const off = s.mount(bold);
        await settle();
        assert.deepEqual([off.el.innerHTML, s.events], ['', []]);
        s.trust(true);
        const on = s.mount(bold);
        await settle();
        assert.deepEqual([off.el.innerHTML, on.el.innerHTML], ['', '<b>drawn</b>']);
        s.dispose();
    });
    await test('a script loads a script address through the one loader, into the document of its own window, and keeps any text in its raw section', async () => {
        const s = scriptHarness(),
            global = globalThis as { document?: unknown },
            before = global.document,
            doc = { title: 'window document' };
        global.document = doc;
        try {
            s.mount(
                `await api.loadScript('https://example.org/lib.js'); api.record("]]> </obsidian:script> {x} <b> &amp; <![[ \`\${1}\`");`,
                'js1',
            );
            await settle();
        } finally {
            global.document = before;
        }
        assert.deepEqual(s.loads, [['https://example.org/lib.js', doc]]);
        assert.equal(s.events[1], ']]> </obsidian:script> {x} <b> &amp; <![[ `${1}`');
        s.dispose();
    });
    await test('block markdown draws into the element its call renders in with no wrapper or styling, renders again on new text and settles once', () =>
        quietObserver(async () => {
            const h = harness(),
                text = new Cell('one'),
                shown = new Cell(true);
            h.registry.resources.set('vault/text', text.read);
            h.registry.resources.set('vault/shown', shown.read);
            h.element('obsidian/markdown', markdownElement({} as never));
            h.registry.schemas.set('obsidian/markdownForm', markdownForm);
            const { el } = h.mount(
                '<Read name="t" from="text"/><Read name="s" from="shown"/><html:div class="box"><obsidian:markdown when={s} form="block" text={t} source="N.md" settled="ready"/></html:div>',
            );
            await ticks();
            assert.equal(el.innerHTML, '<div class="box"><p>one</p></div>');
            await wait(60);
            assert.equal(el.innerHTML, '<div class="box ready"><p>one</p></div>');
            text.set('two');
            await settle();
            assert.equal(el.innerHTML, '<div class="box ready"><p>two</p></div>');
            shown.set(false);
            await settle();
            assert.equal(el.innerHTML, '<div class="box"></div>');
            const { el: wrong } = h.mount('<obsidian:markdown form="table" text="x"/>');
            await settle();
            assert.match(wrong.innerHTML, /obsidian\/markdown\.form requires markdownForm/);
            h.dispose();
        }));
    await test('a note link finds its note by path, then path with .md, then basename, splits a heading after a # past the start and follows renames and edits', () => {
        const v = notesVault({
            Seeds: '',
            'Seeds.md': '',
            'Plans.md': '',
            'Garden/Plans.md': '',
            'Garden/Beds.md': '# Beds\n## Soil\nloam',
        });
        const answer = (target: string) => {
            const { answers, lifetime } = links(v.app, target);
            lifetime.dispose();
            return answers[0];
        };
        const at = (target: string) => answer(target).path;
        assert.deepEqual(
            ['Seeds', 'Seeds.md', 'Plans', 'Garden/Plans', 'Beds', 'Garden/Beds.md', 'Nowhere', '#Beds'].map(at),
            ['Seeds', 'Seeds.md', 'Plans.md', 'Garden/Plans.md', 'Garden/Beds.md', 'Garden/Beds.md', null, null],
        );
        assert.deepEqual(answer('Garden/Beds # Soil '), {
            name: 'Garden/Beds',
            path: 'Garden/Beds.md',
            basename: 'Beds',
            heading: 'Soil',
            headingLine: '## Soil',
        });
        assert.deepEqual(
            [
                answer('Beds#Roots').headingLine,
                answer('Beds#').heading,
                answer('Nowhere#Soil').headingLine,
                answer('#Beds').name,
            ],
            [null, null, null, '#Beds'],
        );
        const followed = links(v.app, 'Beds#Roots');
        v.edit('Garden/Beds.md', '# Beds\n### Roots\ndeep');
        v.rename('Garden/Beds.md', 'Yard/Beds.md');
        assert.deepEqual(
            followed.answers.map(link => [link.path, link.headingLine]),
            [
                ['Garden/Beds.md', null],
                ['Garden/Beds.md', '### Roots'],
                ['Yard/Beds.md', '### Roots'],
            ],
        );
        followed.lifetime.dispose();
        assert.equal(
            [...v.listeners.values()].reduce((count, set) => count + set.size, 0),
            0,
        );
    });
    await test('the targets of the note embeds around an element, innermost first', () => {
        const { el, doc } = blockElement(),
            outer = doc.createElement('div'),
            plain = doc.createElement('div'),
            inner = doc.createElement('div');
        outer.setAttribute('class', 'note-embed-container');
        outer.setAttribute('data-embed-target', 'A.md');
        inner.setAttribute('class', 'note-embed-container');
        inner.setAttribute('data-embed-target', 'B.md');
        outer.append(plain);
        plain.append(inner);
        inner.append(el);
        assert.deepEqual(embedTargets(el), ['B.md', 'A.md']);
        assert.deepEqual(embedTargets(outer as unknown as Element), []);
    });
    const embeds = (initial: Record<string, string>) => {
        const h = harness(),
            v = notesVault(initial);
        h.registry.resources.set('obsidian/noteLink', noteLink(v.app));
        h.registry.resources.set('obsidian/body', noteBody(v.app));
        h.registry.resources.set('obsidian/section', noteSection(v.app));
        h.registry.functions.set(
            'obsidian/embedTargets',
            pure(['element'], ({ element }) => embedTargets(element as Element)),
        );
        h.element('obsidian/markdown', markdownElement(v.app));
        h.registry.schemas.set('obsidian/markdownForm', markdownForm);
        return { ...h, ...v };
    };
    await test('a note embed draws a container with the whole note or a heading section, fades in once settled and follows edits to its note', () =>
        quietObserver(async () => {
            const e = embeds({ 'Garden/Beds.md': 'Intro\n## Soil\nloam\n## Water\ndaily', 'Plans.md': '' });
            const whole = e.mount('<note-embed target="Beds"/>'),
                section = e.mount('<note-embed target="Garden/Beds#Soil"/>'),
                empty = e.mount('<note-embed target="Plans"/>');
            await ticks();
            const container = (path: string, inner: string, ready = '') =>
                `<div class="note-embed-container${ready}" data-embed-target="${path}">${inner}</div>`;
            assert.deepEqual(
                [whole.el.innerHTML, section.el.innerHTML, empty.el.innerHTML],
                [
                    container('Garden/Beds.md', '<p>Intro\n## Soil\nloam\n## Water\ndaily</p>'),
                    container('Garden/Beds.md', '<p>loam</p>'),
                    container('Plans.md', '<p></p>'),
                ],
            );
            await wait(60);
            assert.equal(section.el.innerHTML, container('Garden/Beds.md', '<p>loam</p>', ' note-embed-ready'));
            e.edit('Garden/Beds.md', 'Intro\n## Soil\nclay\n## Water\ndaily');
            await settle();
            assert.deepEqual(
                [whole.el.innerHTML, section.el.innerHTML],
                [
                    container('Garden/Beds.md', '<p>Intro\n## Soil\nclay\n## Water\ndaily</p>', ' note-embed-ready'),
                    container('Garden/Beds.md', '<p>clay</p>', ' note-embed-ready'),
                ],
            );
            e.dispose();
        }));
    await test('a note embed shows its errors: a missing note, a missing heading in a container that never shows, and an embed of a note it is already inside', () =>
        quietObserver(async () => {
            const e = embeds({ 'Garden/Beds.md': '## Soil\nloam' });
            const missing = e.mount('<note-embed target="Nowhere"/>'),
                heading = e.mount('<note-embed target="Beds#Roots"/>'),
                circular = e.mount('<note-embed target="Beds"/>');
            const around = circular.doc.createElement('div');
            around.setAttribute('class', 'note-embed-container');
            around.setAttribute('data-embed-target', 'Garden/Beds.md');
            around.append(circular.el);
            await settle();
            await wait(60);
            assert.deepEqual(
                [missing.el.innerHTML, heading.el.innerHTML, circular.el.innerHTML],
                [
                    '<div class="note-embed-error">Note not found: Nowhere</div>',
                    '<div class="note-embed-container" data-embed-target="Garden/Beds.md"><div class="note-embed-error">Heading not found: Roots</div></div>',
                    '<div class="note-embed-error">Circular embed detected: Beds</div>',
                ],
            );
            e.dispose();
        }));
}
