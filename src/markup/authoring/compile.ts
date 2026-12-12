import { compileExpression, compileInterpolation } from '../expression';
import { MarkupElement, MarkupNode, parseMarkup } from './markup';
import { Source, SourceError, Span } from './source';
import { Definition, Empty, Program, Term, Value } from './terms';
import { nativeTag, domProperty, cssProperty } from '../view/dom-policy';

const reserved = ['args', 'host', 'state', 'event', 'index', 'fm'];
const controls: Record<string, Term['kind']> = {
    Each: 'each',
    Choose: 'choose',
    Else: 'else',
    State: 'state',
    Boundary: 'boundary',
    Slot: 'slot',
    On: 'on',
    Invoke: 'invoke',
    Then: 'then',
    Read: 'read',
    Let: 'let',
    Text: 'element',
    Call: 'call',
    Host: 'host',
};
const declaration = (node: MarkupNode) => node.kind === 'element' && ['Read', 'Let'].includes(node.name);
const hostDeclaration = (node: MarkupNode) => node.kind === 'element' && node.name === 'Host';

export function compile(source: Source): Program {
    const ast = parseMarkup(source);
    const keepWhitespace = new Set<MarkupNode>();
    const groups = [ast.children];
    while (groups.length) {
        const nodes = groups.pop()!;
        nodes.forEach((node, index) => {
            if (node.kind === 'text' && node.verbatim) keepWhitespace.add(node);
            if (
                node.kind === 'text' &&
                !node.text.trim() &&
                !/[\r\n]/.test(node.text) &&
                [nodes[index - 1], nodes[index + 1]].some(n => n && n.kind !== 'element')
            )
                keepWhitespace.add(node);
            if (node.kind === 'element') {
                groups.push(node.children);
                if (
                    node.name === 'Text' &&
                    node.attributes.some(a => a.name === 'preserve' && a.value.text.trim() === 'true')
                )
                    node.children.forEach(child => keepWhitespace.add(child));
            }
        });
    }
    const fail = (node: MarkupNode, message: string): never => {
        throw new SourceError(source, node.span, message);
    };
    const expression = (text: string, span: Span) => {
        try {
            return compileExpression(text);
        } catch (error) {
            throw new SourceError(source, span, (error as Error).message);
        }
    };
    const values = (node: MarkupElement): Record<string, Value> =>
        Object.fromEntries(
            node.attributes.map(({ name, value }) => [
                name,
                value.kind === 'literal'
                    ? { kind: 'literal', value: value.text, span: value.span }
                    : {
                          kind: 'expression',
                          span: value.span,
                          code:
                              value.kind === 'expression'
                                  ? expression(value.text, value.span)
                                  : compileInterpolation(
                                        value.parts.map(part =>
                                            part.kind === 'text' ? part.text : expression(part.text, part.span),
                                        ),
                                    ),
                      },
            ]),
        );
    const flag = (node: MarkupElement, name: string): boolean => {
        const value = values(node)[name];
        const set = !value
            ? false
            : value.kind === 'literal'
              ? value.value
              : value.code.evaluate(() => {
                    throw new Error(`${name} must be constant`);
                });
        return typeof set === 'boolean' ? set : fail(node, `${name} must be a boolean expression`);
    };
    const literal = (node: MarkupElement, name: string, fallback?: string) => {
        const attr = node.attributes.find(a => a.name === name);
        if (!attr) {
            if (fallback !== undefined) return fallback;
            return fail(node, `Missing ${name}`);
        }
        if (attr.value.kind !== 'literal') return fail(node, `${name} must be a literal`);
        return attr.value.text;
    };
    const emptiness = (node: MarkupElement): Empty =>
        !node.attributes.some(a => a.name === 'empty')
            ? 'keep'
            : literal(node, 'empty') === 'omit'
              ? 'omit'
              : fail(node, 'empty takes "omit"');
    const prevention = (node: MarkupElement): boolean =>
        !node.attributes.some(a => a.name === 'default')
            ? false
            : literal(node, 'default') === 'prevent'
              ? true
              : fail(node, 'default takes "prevent"');
    // Postorder lowering avoids a call-stack limit for deeply nested markup.
    const lowered = new Map<MarkupNode, Term>();
    const lower = (roots: MarkupNode[]): Term[] => {
        let viewSeen = false;
        for (const node of roots) {
            if ((node.kind === 'text' && !node.text.trim()) || hostDeclaration(node)) continue;
            if (declaration(node)) {
                if (viewSeen) fail(node, 'Read/Let declarations must precede views');
            } else viewSeen = true;
        }
        const work = roots.map(node => ({ node, visited: false }));
        while (work.length) {
            const { node, visited } = work.pop()!;
            if (node.kind === 'element' && !visited) {
                work.push({ node, visited: true });
                for (const child of node.children) work.push({ node: child, visited: false });
                continue;
            }
            if (node.kind !== 'element') {
                if (node.kind === 'text' && !node.text.trim() && !keepWhitespace.has(node)) continue;
                const value: Value =
                    node.kind === 'text'
                        ? { kind: 'literal', value: node.text, span: node.span }
                        : { kind: 'expression', code: expression(node.text, node.span), span: node.span };
                lowered.set(node, { kind: 'text', id: node.id, value, source, span: node.span });
                continue;
            }
            const kind = node.name.startsWith('template:')
                ? 'template'
                : (controls[node.name] ??
                  (node.name.startsWith('html:') || node.name.startsWith('svg:') ? 'element' : 'call'));
            if (kind === 'element' || kind === 'host') {
                try {
                    if (kind === 'element') nativeTag(node.name === 'Text' ? 'html:span' : node.name);
                    for (const attr of node.attributes) {
                        if (node.name === 'Text' && attr.name === 'preserve') continue;
                        if (attr.name.startsWith('css:')) cssProperty(attr.name.slice(4));
                        else domProperty(attr.name);
                    }
                } catch (error) {
                    fail(node, (error as Error).message);
                }
            }
            if (kind === 'element' && node.children.some(hostDeclaration))
                fail(
                    node,
                    'Host decorates the element a component or block renders into; set attributes on a native element directly',
                );
            if (['Component', 'Arg', 'Preset', 'Import'].includes(node.name))
                fail(node, `${node.name} is not a view/action term here`);
            if (['read', 'let', 'invoke', 'slot', 'host'].includes(kind) && !node.selfClosing)
                fail(node, `${node.name} must be self-closing`);
            if (kind === 'then' && !node.selfClosing)
                fail(node, 'Then is a self-closing binding for subsequent actions');
            const names: Record<string, string[]> = {
                read: ['name', 'from'],
                let: ['name'],
                each: ['as'],
                state: ['name'],
                on: ['event'],
                then: ['as'],
            };
            for (const key of names[kind] ?? []) literal(node, key);
            if (['read', 'let', 'state', 'each'].includes(kind)) {
                const key = kind === 'each' ? 'as' : 'name',
                    binding = literal(node, key);
                if (!/^[A-Za-z_]\w*$/.test(binding) || reserved.includes(binding))
                    fail(node, `Invalid or reserved binding ${binding}`);
                const position = kind === 'each' ? literal(node, 'index', 'index') : 'index';
                if (
                    position !== 'index' &&
                    (!/^[A-Za-z_]\w*$/.test(position) || [...reserved, binding].includes(position))
                )
                    fail(node, `Invalid or reserved index binding ${position}`);
            }
            if (
                kind === 'invoke' &&
                Number(node.attributes.some(a => a.name === 'action')) +
                    Number(node.attributes.some(a => a.name === 'command')) !==
                    1
            )
                fail(node, 'Invoke selects exactly one action or command');
            if (
                kind === 'slot' &&
                Number(node.attributes.some(a => a.name === 'name')) +
                    Number(node.attributes.some(a => a.name === 'view')) !==
                    1
            )
                fail(node, 'Slot selects exactly one view Arg by name or one view value');
            if (kind === 'template' && node.attributes.length)
                fail(
                    node,
                    'A template names no parameters; the component declares them once on its Arg, as let:name="type", and the template reads them by name',
                );
            const children = node.children.map(c => lowered.get(c)).filter(Boolean) as Term[];
            if (kind === 'choose') {
                const otherwise = children.filter(c => c.kind === 'else');
                if (otherwise.length > 1 || (otherwise.length && children[children.length - 1].kind !== 'else'))
                    fail(node, 'Choose has at most one Else, at the end');
            }
            let viewSeen = false;
            for (const child of children) {
                if (child.kind === 'host') continue;
                if (child.kind === 'read' || child.kind === 'let') {
                    if (viewSeen) fail(node, 'Read/Let declarations must precede views');
                } else viewSeen = true;
            }
            const site = { id: node.id, source, span: node.span },
                attrs = values(node);
            const guard = kind === 'element' || kind === 'call' ? attrs.when : undefined;
            if (guard) delete attrs.when;
            const required = (name: string): Value => attrs[name] ?? fail(node, `Missing ${name}`);
            const rest = (...names: string[]) =>
                Object.fromEntries(Object.entries(attrs).filter(([name]) => !names.includes(name)));
            const only = (...names: string[]) => {
                for (const name of Object.keys(attrs))
                    if (!names.includes(name)) fail(node, `Unexpected ${name} on ${node.name}`);
            };
            const constant = (value: unknown): Value => ({ kind: 'literal', value, span: node.span });
            const css = () =>
                Object.fromEntries(
                    Object.entries(attrs)
                        .filter(([name]) => name.startsWith('css:'))
                        .map(([name, value]) => [name.slice(4), value]),
                );
            let term: Term;
            switch (kind) {
                case 'each':
                    only('items', 'as', 'key', 'index');
                    term = {
                        ...site,
                        kind,
                        items: required('items'),
                        as: literal(node, 'as'),
                        index: literal(node, 'index', 'index'),
                        key: required('key'),
                        children,
                    };
                    break;
                case 'choose':
                    only('when');
                    term = {
                        ...site,
                        kind,
                        when: required('when'),
                        yes: children.filter(c => c.kind !== 'else'),
                        no:
                            children.find((c): c is Extract<Term, { kind: 'else' }> => c.kind === 'else')?.children ??
                            [],
                    };
                    break;
                case 'else':
                    only();
                    term = { ...site, kind, children };
                    break;
                case 'state':
                    only('name', 'initial', 'in');
                    term = {
                        ...site,
                        kind,
                        name: literal(node, 'name'),
                        children,
                        home: attrs.in
                            ? { kind: 'location', handle: attrs.in, initial: attrs.initial }
                            : { kind: 'cell', initial: required('initial') },
                    };
                    break;
                case 'read':
                    term = {
                        ...site,
                        kind,
                        name: literal(node, 'name'),
                        resource: literal(node, 'from'),
                        args: rest('name', 'from'),
                    };
                    break;
                case 'let':
                    only('name', 'value');
                    term = { ...site, kind, name: literal(node, 'name'), value: required('value') };
                    break;
                case 'slot':
                    if (attrs.view) {
                        only('view');
                        term = { ...site, kind, target: { kind: 'view', value: attrs.view }, args: {} };
                    } else
                        term = {
                            ...site,
                            kind,
                            target: { kind: 'arg', name: literal(node, 'name') },
                            args: rest('name'),
                        };
                    break;
                case 'on':
                    only('event', 'when', 'default');
                    term = {
                        ...site,
                        kind,
                        event: literal(node, 'event'),
                        when: attrs.when,
                        prevent: prevention(node),
                        children,
                    };
                    break;
                case 'then':
                    only('as');
                    term = { ...site, kind, as: literal(node, 'as') };
                    break;
                case 'invoke':
                    if (attrs.action) {
                        only('action');
                        term = { ...site, kind, target: { kind: 'action', value: attrs.action } };
                    } else
                        term = {
                            ...site,
                            kind,
                            target: { kind: 'command', name: literal(node, 'command'), args: rest('command') },
                        };
                    break;
                case 'template':
                    term = { ...site, kind, name: node.name.slice(9), children };
                    break;
                case 'boundary':
                    only('retain');
                    term = {
                        ...site,
                        kind,
                        retain: attrs.retain ?? constant(true),
                        body: children.filter(c => c.kind !== 'template'),
                        pending: children.find(
                            (c): c is Extract<Term, { kind: 'template' }> =>
                                c.kind === 'template' && c.name === 'pending',
                        )?.children,
                        error: children.find(
                            (c): c is Extract<Term, { kind: 'template' }> =>
                                c.kind === 'template' && c.name === 'error',
                        )?.children,
                    };
                    break;
                case 'element':
                    if (!attrs.leave !== !attrs.linger)
                        fail(
                            node,
                            'leave names the class an element leaves with and linger how many ms it stays; give both',
                        );
                    term = {
                        ...site,
                        kind,
                        tag: node.name === 'Text' ? 'html:span' : node.name,
                        props: Object.fromEntries(
                            Object.entries(rest('preserve', 'empty', 'leave', 'linger')).filter(
                                ([name]) => !name.startsWith('css:'),
                            ),
                        ),
                        styles: css(),
                        empty: emptiness(node),
                        children,
                        ...(attrs.leave ? { leave: { leave: attrs.leave, linger: attrs.linger } } : {}),
                    };
                    break;
                case 'host':
                    for (const name of Object.keys(attrs))
                        if (name !== 'class' && !name.startsWith('data-') && !name.startsWith('css:'))
                            fail(node, `Host sets class, data-* and css: values, not ${name}`);
                    term = {
                        ...site,
                        kind,
                        props: Object.fromEntries(Object.entries(attrs).filter(([name]) => !name.startsWith('css:'))),
                        styles: css(),
                    };
                    break;
                case 'call':
                    if (node.name === 'Call') {
                        only('component', 'args');
                        term = {
                            ...site,
                            kind,
                            name: node.name,
                            args: {},
                            children,
                            dynamic: { component: required('component'), args: attrs.args ?? constant({}) },
                        };
                    } else term = { ...site, kind, name: node.name, args: attrs, children };
                    break;
                default:
                    return fail(node, `Cannot lower ${node.name}`);
            }
            lowered.set(node, guard ? { ...site, kind: 'choose', when: guard, yes: [term], no: [] } : term);
        }
        return roots.map(n => lowered.get(n)).filter(Boolean) as Term[];
    };
    const imports: Record<string, string> = {};
    const importNodes = (nodes: MarkupNode[], into: Record<string, string>) =>
        nodes.filter(node => {
            if (node.kind !== 'element' || node.name !== 'Import') return true;
            const name = literal(node, 'name');
            if (Object.prototype.hasOwnProperty.call(into, name)) fail(node, `Duplicate import ${name}`);
            into[name] = literal(node, 'from');
            return false;
        });
    const top = importNodes(ast.children, imports),
        definitions: Definition[] = [],
        views: MarkupNode[] = [];
    for (const node of top) {
        if (node.kind === 'text' && !node.text.trim()) continue;
        if (node.kind !== 'element' || !['Component', 'Preset'].includes(node.name)) {
            views.push(node);
            continue;
        }
        const id = literal(node, 'name');
        if (definitions.some(d => d.id === id)) fail(node, `Duplicate definition ${id}`);
        const args: Definition['args'] = {},
            localImports = { ...imports };
        const body: MarkupNode[] = [];
        let bodySeen = false;
        for (const child of importNodes(node.children, localImports)) {
            if (child.kind === 'text' && !child.text.trim()) continue;
            if (child.kind === 'element' && child.name === 'Arg') {
                if (bodySeen) fail(child, 'Arg declarations must precede the body');
                const name = literal(child, 'name'),
                    type = literal(child, 'type', 'string');
                if (name in args) fail(child, `Duplicate argument ${name}`);
                if (name === 'when') fail(child, 'when is reserved for conditional rendering');
                const attrs = values(child);
                const required = flag(child, 'required');
                const parameters = child.attributes.filter(a => a.name.startsWith('let:'));
                for (const attr of child.attributes)
                    if (
                        !['name', 'type', 'required', 'default', 'description'].includes(attr.name) &&
                        !attr.name.startsWith('let:')
                    )
                        fail(child, `Unexpected ${attr.name} on Arg`);
                for (const param of parameters)
                    if (
                        param.value.kind !== 'literal' ||
                        !/^[A-Za-z_]\w*$/.test(param.name.slice(4)) ||
                        reserved.filter(word => word !== 'index').includes(param.name.slice(4))
                    )
                        fail(child, 'Arg parameters use let:name="type" with an unreserved name');
                const closure = type === 'view' || type === 'action';
                if (!child.selfClosing && !closure) fail(child, 'Only view/action Args have body defaults');
                if (parameters.length && type !== 'view') fail(child, 'Only view Args declare parameters');
                if (attrs.default && !child.selfClosing)
                    fail(child, 'Arg selects a default attribute or body, never both');
                args[name] = {
                    type,
                    required,
                    params: Object.fromEntries(parameters.map(a => [a.name.slice(4), a.value.text])),
                    ...(attrs.description ? { description: literal(child, 'description') } : {}),
                    default:
                        !child.selfClosing && closure
                            ? { kind: type as 'view' | 'action', body: lower(child.children) }
                            : attrs.default
                              ? { kind: 'value', value: attrs.default }
                              : undefined,
                };
            } else {
                bodySeen = true;
                body.push(child);
            }
        }
        const bindings = values(node);
        delete bindings.name;
        delete bindings.of;
        delete bindings.description;
        definitions.push({
            id,
            args,
            body: lower(body),
            source,
            imports: localImports,
            ...(node.name === 'Preset' ? { preset: literal(node, 'of'), bindings } : {}),
            ...Object.fromEntries(
                (node.name === 'Preset' ? ['description'] : ['description', 'title', 'icon'])
                    .filter(name => node.attributes.some(a => a.name === name))
                    .map(name => [name, literal(node, name)]),
            ),
            ...(node.name === 'Component' && flag(node, 'part') ? { part: true } : {}),
        });
    }
    if (definitions.length && views.length)
        fail(views[0], 'Definitions and invocation views cannot share a source unit');
    for (const def of definitions)
        if (Object.prototype.hasOwnProperty.call(imports, def.id))
            throw new SourceError(source, { start: 0, end: 1 }, `Import conflicts with local definition ${def.id}`);
    return { source, definitions, body: lower(views), imports };
}
