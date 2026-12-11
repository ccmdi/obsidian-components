import { test } from 'node:test';
import { strict as assert } from 'assert';
import { Source } from '../src/markup/authoring/source';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource } from '../src/markup/kernel/resources';
import { ComposedRuntime } from '../src/markup/composed';
import { installPackage } from '../src/markup/package';
import { pure } from '../src/markup/pure';
import { commit } from '../src/markup/standard/commit';
import { values } from '../src/markup/standard/values';
import { check } from '../src/markup/view/check';
import { Registry } from '../src/markup/view/registry';
import { dialogCommands, Modals } from '../src/markup/adapters/obsidian/dialogs';
import { widgetGrid } from '../src/markup/adapters/obsidian/widget-grid';
import { untrusted } from './scripts';

const shelf = `<Component name="shelf" description="Books on a shelf">
 <Arg name="books" type="list" required={true}/>
 <Arg name="title" type="string" default="Shelf"/>
 <Arg name="limit" type="number" default={3}/>
 <Arg name="choose" type="action"/>
 <Arg name="content" type="view" let:book="record" let:index="number"/>
 <Read name="today" from="demo/today"/>
 <State name="open" initial={false}>
  <html:section class="shelf">
   <html:h3>{args.title} {today}</html:h3>
   <Each items={args.books} as="book" key={book.id}>
    <html:div class="book" when={index < args.limit}>
     <Slot name="content" book={book} index={index}/>
     <On event="click"><Invoke action={args.choose}/><Invoke command="demo/note" text={book.title}/></On>
    </html:div>
   </Each>
   <html:button when={!open}><On event="click"><Invoke command="std/commit" target={state.open} value={true}/></On>More</html:button>
  </html:section>
 </State>
</Component>
<Preset name="short-shelf" of="shelf" limit={1}/>`;
const today: Resource<void, string> = { key: () => '', open: (_input, sink) => sink.ready('Monday') };
const registry = (...files: Source[]) => {
    const registry = new Registry();
    installPackage(
        registry,
        { namespace: 'std', sources: [], functions: values, commands: { commit } },
        () => () => {},
    );
    installPackage(
        registry,
        {
            namespace: 'demo',
            sources: [],
            functions: { shout: pure(['text'], ({ text }) => String(text).toUpperCase()) },
            resources: { today },
            commands: { note: () => undefined },
        },
        (source, namespace) => registry.install(source, namespace),
    );
    for (const file of files) registry.install(file, 'vault');
    return registry;
};
const file = (text: string): Source => ({ path: 'Components/library.component', text });
const fence = (text: string, lineOffset = 4): Source => ({ path: 'Notes/Reading.md', text, lineOffset });
const problems = (text: string) =>
    check(registry(file(shelf)), [file(shelf), fence(text)]).map(p => `${p.file}:${p.line}:${p.column}: ${p.message}`);
const one = (text: string, expected: string) => assert.deepEqual(problems(text), [`Notes/Reading.md:${expected}`]);

test('a vault whose definitions and blocks agree has no problems', () => {
    assert.deepEqual(
        problems(`<Let name="books" value={array(record("id", 1, "title", "Dune"))}/>
<shelf books={books} title={demo:shout("mine")}>
 <html:em>{book.title} at {index}</html:em>
 <On event="choose"><Invoke command="demo/note" text={event.value}/></On>
</shelf>
<short-shelf books={books}/>
<Choose when={fm.rating > 3}><html:p>Good</html:p><Else><html:p>{host.path}</html:p></Else></Choose>`),
        [],
    );
});
test('constant checking does not evaluate a default that references a binding on an unused branch', () => {
    const source = file(
        '<Component name="lazy"><Arg name="value" type="string" default={if(true, 7, host.path)}/></Component>',
    );
    assert.deepEqual(check(registry(source), [source]), []);
});

test('a parse or compile error is reported where the compiler puts it, on the note line', () => {
    one(
        '<html:div>\n  <html:p>open\n</html:div>',
        '7:1: Expected </html:p> for <html:p> at offset 13, got </html:div>',
    );
    one('<html:div title={1 +}/>', '5:17: Unexpected end of expression');
    one('<html:script/>', '5:1: Unsupported native element html:script');
});
test('a call of a component that does not exist, element or not, is reported at the call', () => {
    one('<html:p>x</html:p>\n<bookcase books={array()}/>', '6:1: Unknown component bookcase');
    one('<demo:widget/>', '5:1: Unknown component demo:widget');
});
test('unknown and missing arguments, and arguments of the wrong type, are reported at the argument', () => {
    one('<shelf books={array()} colour="red"/>', '5:31: Unknown argument colour on vault/shelf');
    one('<shelf title="x"/>', '5:1: Missing argument books on vault/shelf');
    one('<shelf books={array()} limit="2"/>', '5:30: vault/shelf.limit requires number');
    one('<shelf books={record("a", 1)}/>', '5:14: vault/shelf.books requires list');
    one(
        '<shelf books={array()}><On event="title"><Invoke command="demo/note"/></On></shelf>',
        '5:24: vault/shelf.title requires string',
    );
});
test('unknown functions, resources and commands, and too many function arguments, are reported', () => {
    one('<html:p>{whisper("x")}</html:p>', '5:9: Unknown function whisper');
    one('<html:p>{demo:shout("x", "y")}</html:p>', '5:9: Too many function arguments: demo:shout takes 1');
    one('<Read name="weather" from="demo/weather"/>\n<html:p>{weather}</html:p>', '5:1: Unknown resource demo/weather');
    one(
        '<html:button><On event="click"><Invoke command="demo/delete"/></On>x</html:button>',
        '5:32: Unknown command demo/delete',
    );
});
test('names that do not resolve are reported: bindings, Lets, Reads, slot parameters, args and states', () => {
    one('<html:p>{title}</html:p>', '5:9: Unknown binding title');
    one('<html:p>{args.title}</html:p>', '5:9: Unknown binding args');
    one('<shelf books={array()}><html:em>{author}</html:em></shelf>', '5:33: Unknown binding author');
    one(
        '<html:button><On event="click"><Invoke command="std/commit" target={state.count}/></On>x</html:button>',
        '5:68: Unknown binding state',
    );
    one('<Each items={array(1)} as="n" key={n}><html:p>{n} {i}</html:p></Each>', '5:51: Unknown binding i');
    const broken = shelf.replace('{args.title} {today}', '{args.heading} {state.closed}');
    assert.deepEqual(
        check(registry(file(shelf)), [file(broken)]).map(p => `${p.line}:${p.column}: ${p.message}`),
        ['10:13: vault/shelf has no argument heading', '10:28: No State closed encloses this'],
    );
});
test('invalid structure is reported: Else outside Choose, actions in views, slots of no view Arg, templates on elements, duplicates', () => {
    one('<html:p>x</html:p>\n<Else><html:p>y</html:p></Else>', '6:1: else is not a view term');
    one('<Invoke command="demo/note"/>', '5:1: invoke is not a view term');
    one('<Slot name="content"/>', '5:1: Slot requires a view-typed argument');
    one('<html:div><template:row><html:p>x</html:p></template:row></html:div>', '5:11: template is not a view term');
    one(
        '<shelf books={array()}><On event="choose" default="prevent"><Invoke command="demo/note"/></On></shelf>',
        '5:24: default="prevent" is for an On of a native element',
    );
    one(
        '<html:button><On event="click"><html:b>x</html:b></On>x</html:button>',
        '5:32: Action body requires Invoke, Choose or Then',
    );
    one(
        '<Let name="n" value={1}/>\n<html:div><Let name="n" value={2}/><html:p>{n}</html:p></html:div>',
        '6:11: Duplicate binding n',
    );
    one(
        '<Component name="x"><html:p/></Component>',
        '5:1: This source declares components; put definitions in the components folder',
    );
});
test('a definition file holding a view, a type no schema names, a slot passing what its Arg does not declare and a cycle are reported in the file', () => {
    const text = `<Component name="ping"><Arg name="at" type="moment"/><pong><html:p>{row}</html:p></pong></Component>
<Component name="pong"><Arg name="content" type="view" let:row="record"/><Slot name="content" row={record()} extra={2}/><ping/></Component>`;
    const loose = { path: 'Components/loose.component', text: '<html:p>loose</html:p>' };
    assert.deepEqual(
        check(registry(file(text)), [file(text), loose]).map(p => `${p.file}:${p.line}:${p.column}: ${p.message}`),
        [
            'Components/library.component:1:24: Unknown type moment',
            'Components/library.component:1:54: Definition cycle: vault/ping → vault/pong → vault/ping',
            'Components/library.component:2:116: Slot content passes extra, which its Arg does not declare with let:extra',
            'Components/library.component:2:121: Definition cycle: vault/pong → vault/ping → vault/pong',
            'Components/loose.component:1:1: Definition sources contain declarations only',
        ],
    );
});
test('every built-in definition compiles against the std and obsidian packages', () => {
    const app: any = {
        loadLocalStorage: () => null,
        saveLocalStorage: () => {},
        workspace: { onLayoutReady: () => {} },
        vault: { on: () => ({}), offref: () => {}, getAbstractFileByPath: () => null, getFiles: () => [] },
        metadataCache: { on: () => ({}), offref: () => {} },
    };
    const globals = globalThis as any,
        before = globals.document;
    globals.document = { createElement: () => ({ remove: () => {} }), head: { append: () => {} } };
    try {
        const runtime = new ComposedRuntime(app, new Lifetime(), untrusted);
        runtime.installPackage({
            namespace: 'obsidian',
            sources: [],
            elements: { 'widget-grid': widgetGrid(app, {} as never) },
            commands: dialogCommands(app, {} as Modals),
        });
        assert.ok(runtime.registry.definitions.size > 50);
        assert.deepEqual(check(runtime.registry, []), []);
    } finally {
        globals.document = before;
    }
});
