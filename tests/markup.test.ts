import { test } from 'node:test';
import { strict as assert } from 'assert';
import { findElement, MarkupElement, parseMarkup } from '../src/markup/authoring/markup';
import { SourceError } from '../src/markup/authoring/source';
import { tokenize } from '../src/markup/authoring/tokenizer';

const parse = (text: string) => parseMarkup({ path: 'Example.md', text });

test('tag, name, attribute and full-element spans preserve exact UTF-16 source slices', () => {
    const text = '<grid gap={12}>\r\n <card title="😀 &amp; x"/>\r\n</grid>';
    const doc = parse(text),
        grid = doc.children[0] as MarkupElement;
    const card = grid.children[1] as MarkupElement;
    assert.equal(text.slice(grid.span.start, grid.span.end), text);
    assert.equal(text.slice(card.nameSpan.start, card.nameSpan.end), 'card');
    const attr = card.attributes[0];
    assert.equal(text.slice(attr.span.start, attr.span.end), 'title="😀 &amp; x"');
    assert.equal(attr.value.text, '😀 & x');
    assert.equal(findElement(doc, card.id), card);
});
test('expression quotes and escapes protect braces and greater-than signs', () => {
    const node = parse('<card title={if(args.count > 0, "a}b", "c\\\"}d")}/>').children[0] as MarkupElement;
    assert.equal(node.attributes[0].value.text, 'if(args.count > 0, "a}b", "c\\\"}d")');
});
test('quoted values with braces interpolate; without braces they stay literal; escaped braces are text', () => {
    const node = parse(
        '<card a="by {args.title}!" b={args.title} c="plain &amp; x" d="&#123;x&#125;" e=\'{if(x, "}", \'q\')} {y}\'/>',
    ).children[0] as MarkupElement;
    const [a, b, c, d, e] = node.attributes.map(attr => attr.value);
    assert.equal(a.kind, 'interpolation');
    if (a.kind === 'interpolation')
        assert.deepEqual(
            a.parts.map(part => [part.kind, part.text]),
            [
                ['text', 'by '],
                ['expression', 'args.title'],
                ['text', '!'],
            ],
        );
    assert.equal(b.kind, 'expression');
    assert.deepEqual([c.kind, c.text, d.kind, d.text], ['literal', 'plain & x', 'literal', '{x}']);
    if (e.kind === 'interpolation')
        assert.deepEqual(
            e.parts.map(part => part.text),
            ['if(x, "}", \'q\')', ' ', 'y'],
        );
    else assert.fail('expected an interpolation');
    for (const text of ['<x a="}"/>', '<x a="{y"/>', '<x a="a{b}c/>']) assert.throws(() => parse(text), SourceError);
});
test('text, interpolation, entities and comments remain separate without HTML recovery', () => {
    const node = parse('<html:p>Hello {args.name} &amp; &#123;world&#125;<!-- ignored --></html:p>')
        .children[0] as MarkupElement;
    assert.equal(node.children.length, 3);
    assert.equal((node.children[2] as any).text, ' & {world}');
});
test('names are case-sensitive and mismatched closing tags locate both sides', () => {
    assert.throws(
        () => parse('<grid>\n  </Grid>'),
        error =>
            error instanceof SourceError &&
            error.line === 2 &&
            error.column === 3 &&
            error.related.length === 1 &&
            error.message.includes('Expected </grid>'),
    );
});
test('duplicates, bare attributes, missing separators and unquoted strings fail', () => {
    for (const text of ['<x a="x" a="y"/>', '<x disabled/>', '<x a="1"b="2"/>', '<x a=hello/>'])
        assert.throws(() => parse(text), SourceError);
});
test('truncated tags, comments, strings and expressions never return partial trees', () => {
    for (const text of ['<x>', '<x a="', '<x a={foo', '<!-- x', '<x', '</x>', '<x a="x"'])
        assert.throws(() => parse(text), SourceError);
});
test('invalid entities and stray closing braces are positioned source errors', () => {
    for (const text of ['&unknown;', '&constructor;', '&#xD800;', '&#1114112;', '}'])
        assert.throws(() => parse(text), SourceError);
});
test('deep finite nesting is iterative and missing end tags still diagnose correctly', () => {
    const text = '<x>'.repeat(10_000) + '</x>'.repeat(10_000);
    assert.equal(parse(text).children.length, 1);
    assert.throws(() => parse(text.slice(0, -4)), SourceError);
});
test('budgets fail explicitly and namespace names remain generic tokens', () => {
    assert.throws(() => parse('x'.repeat(1_000_001)), /source size budget/);
    const [token] = tokenize({ path: 'Example.md', text: '<template:item let:row="record"/>' });
    assert.equal(token.kind, 'open');
    if (token.kind === 'open') assert.equal(token.name, 'template:item');
});
test('a raw section is text exactly as written: markup, braces, entities, comments and backticks alike, a line break at either end belonging to the delimiters', () => {
    const raw = (text: string) => {
        const [token] = tokenize({ path: 'Example.md', text });
        assert.ok(token.kind === 'text' && token.verbatim);
        return token.text;
    };
    const hostile = 'if (a < b && c > {d}) { el.innerHTML = "<b>&amp;</b>"; } <!-- no --> }{ </x> ]] > `${x}`\n```\n';
    assert.equal(raw(`<![[\n${hostile}\n]]>`), hostile);
    assert.equal(raw(`<![js1[${'a ]]> b'}]js1]>`), 'a ]]> b');
    assert.equal(raw('<![x-2_y[ ]x]> ]x-2_y]>'), ' ]x]> ');
    assert.deepEqual(
        [
            '<![[]]>',
            '<![[\n]]>',
            '<![[\r\n]]>',
            '<![[\n\n]]>',
            '<![[\n\nx\n\n]]>',
            '<![[\r\nx\r\ny\r\n]]>',
            '<![[  ]]>',
        ].map(raw),
        ['', '', '', '', '\nx\n', 'x\r\ny', '  '],
    );
    const text = 'a<![[ {b} ]]>c',
        tokens = [...tokenize({ path: 'Example.md', text })];
    assert.deepEqual(
        tokens.map(token => [
            token.kind,
            'text' in token ? token.text : '',
            text.slice(token.span.start, token.span.end),
        ]),
        [
            ['text', 'a', 'a'],
            ['text', ' {b} ', '<![[ {b} ]]>'],
            ['text', 'c', 'c'],
        ],
    );
    const pre = parse('<html:pre><![[\n  ]]></html:pre>').children[0] as MarkupElement;
    assert.deepEqual(
        pre.children.map(child => child.kind === 'text' && [child.text, child.verbatim]),
        [['  ', true]],
    );
});
test('an unclosed raw section, or one whose label is not a run of letters, digits, _ and -, fails', () => {
    for (const text of ['<![[ x', '<![a[ x ]]>', '<![a b[ x ]a b]>', '<![x', '<![[ x ]x]>'])
        assert.throws(() => parse(text), SourceError, text);
});
