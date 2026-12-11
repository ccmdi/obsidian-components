import { test } from 'node:test';
import { strict as assert } from 'assert';
import { highlight } from '../src/markup/authoring/highlight';

const typesOf = (text: string, fragment: string) =>
    highlight(text)
        .filter(h => text.slice(h.from, h.to) === fragment)
        .map(h => ('type' in h ? h.type : `language:${h.language}`));

const samples = [
    '<clock type="analog" size={150}/>',
    '<!-- a comment with <tag/> and {braces} -->\n<html:div class="x" css:margin-top="1em">\n <html:p>Read {fm.read} of {fm.pages}</html:p>\n</html:div>',
    '<progress-bar progress={round(fm.read / fm.pages * 100)} label="Progress: {fm.read}/{fm.pages}"/>',
    '<pill when={fm.status == "reading" && fm.pages > 0}>Reading &amp; more</pill>',
    '<Let name="columns" value={if(trim(args.columns) == "", array(record("id", "todo")), null)}/>',
    '<obsidian:script source={host.path}><![js[\nconst x = `a ${1}`; // c\n]js]></obsidian:script>',
    '<html:pre><![[ raw <tags> and {braces} ]]></html:pre>',
    '<a x="1"/>\n<b y="unclosed\n<c z={1}/>',
    '<a>{unclosed</a>\n<b/>',
    '<a when={fm.x @ 2}/>',
];

test('every sample highlights as ordered stretches inside the text, none overlapping', () => {
    for (const text of samples) {
        const stretches = highlight(text);
        assert.ok(stretches.length > 0, text);
        stretches.forEach((h, i) => {
            assert.ok(h.from < h.to && h.to <= text.length, text);
            if (i) assert.ok(stretches[i - 1].to <= h.from, text);
        });
    }
});

test('tags, namespaces, attributes, expressions, comments and entities get their Prism token types', () => {
    const text =
        '<!-- c -->\n<html:div css:margin-top="1em" when={fm.status == "reading" && size(x) > 0}>Read {if(a, true, null)} &amp; more</html:div>';
    const expected: [string, string[]][] = [
        ['<!-- c -->', ['comment']],
        ['html:', ['namespace', 'namespace']],
        ['div', ['tag', 'tag']],
        ['css:', ['namespace']],
        ['margin-top', ['attr-name']],
        ['"1em"', ['attr-value']],
        ['"reading"', ['string']],
        ['==', ['operator']],
        ['size', ['function']],
        ['if', ['keyword']],
        ['true', ['boolean']],
        ['null', ['keyword']],
        ['fm.status', []],
        ['&amp;', ['entity']],
        ['</', ['punctuation']],
    ];
    for (const [fragment, types] of expected) assert.deepEqual(typesOf(text, fragment), types, fragment);
});

test('a quoted literal with interpolations is an attribute value around highlighted expressions', () => {
    const text = '<pill label="Done: {fm.read}/{fm.pages}"/>';
    assert.deepEqual(typesOf(text, '"Done: '), ['attr-value']);
    assert.deepEqual(typesOf(text, '/'), ['attr-value']);
    assert.deepEqual(typesOf(text, '{'), ['punctuation', 'punctuation']);
    assert.deepEqual(typesOf(text, '/>'), ['punctuation']);
});

test("a raw section's text is handed to the language its label names", () => {
    const text = '<obsidian:script><![JS[\nconst x = 1;\n]JS]></obsidian:script><html:pre><![[ <b/> ]]></html:pre>';
    assert.deepEqual(typesOf(text, '<![JS['), ['punctuation']);
    assert.deepEqual(typesOf(text, '\nconst x = 1;\n'), ['language:js']);
    assert.deepEqual(typesOf(text, ']JS]>'), ['punctuation']);
    assert.deepEqual(typesOf(text, ' <b/> '), []);
});

test('source the tokenizer refuses stays plain up to the next tag, and the rest keeps its colours', () => {
    const text = '<a x="1"/>\n<b y="unclosed\n<c z={1}/>';
    assert.deepEqual(typesOf(text, 'a'), ['tag']);
    assert.deepEqual(typesOf(text, 'b'), []);
    assert.deepEqual(typesOf(text, 'c'), ['tag']);
    assert.deepEqual(typesOf(text, '1'), ['number']);
    assert.deepEqual(typesOf('<a when={fm.x @ 2}/>', 'fm.x'), []);
    assert.deepEqual(typesOf('<a when={fm.x @ 2}/>', '/>'), ['punctuation']);
});
