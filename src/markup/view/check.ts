import { compile } from '../authoring/compile';
import { MarkupElement, parseMarkup } from '../authoring/markup';
import { Source, SourceError, Span } from '../authoring/source';
import { Arg, Definition, Program, Term, Value } from '../authoring/terms';
import { verbatim } from './evaluate';
import { Closure } from './model';
import { Registry } from './registry';

/** One thing a source gets wrong, at the line and column where it starts. */
export interface Problem {
    file: string;
    line: number;
    column: number;
    message: string;
}

/**
 * What a stretch of markup can name: its bindings, the definition whose `args` it reads, the States around it, the view Args a Slot reaches,
 * and where its names resolve. `open` when a caller passes bindings that cannot be known before it runs.
 */
interface Scope {
    vars: Set<string>;
    definition?: Definition;
    states: string[];
    slots: Record<string, Record<string, string>>;
    imports: Record<string, string>;
    namespace: string;
    open: boolean;
}
type Call = Extract<Term, { kind: 'call' }>;
type Element = Extract<Term, { kind: 'element' }>;
type On = Extract<Term, { kind: 'on' }>;
type Template = Extract<Term, { kind: 'template' }>;

const nowhere: Span = { start: 0, end: 0 };
const namespaceOf = (definition: Definition) => definition.id.split('/')[0];
const bind = (scope: Scope, ...names: string[]): Scope => ({ ...scope, vars: new Set([...scope.vars, ...names]) });

/**
 * Compiles every source and every registered definition against the registry's capabilities, without evaluating any of them.
 * A definition file given as a source is checked as given, in place of what the registry holds from it.
 */
export function check(registry: Registry, sources: Source[]): Problem[] {
    const checker = new Checker(registry),
        given = new Set(sources.map(source => source.path));
    for (const source of sources) checker.source(source);
    for (const definition of registry.definitions.values())
        if (!given.has(definition.source.path)) checker.definition(definition);
    checker.cycles();
    const seen = new Set<string>();
    return checker.problems
        .filter(problem => !seen.has(JSON.stringify(problem)) && !!seen.add(JSON.stringify(problem)))
        .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
}

class Checker {
    readonly problems: Problem[] = [];
    private calls = new Map<string, { to: string; source: Source; span: Span }[]>();
    private declarations = new Map<Source, MarkupElement[]>();
    constructor(private registry: Registry) {}

    source(source: Source): void {
        let program: Program;
        try {
            program = compile(source);
        } catch (error) {
            return error instanceof SourceError
                ? this.found(error)
                : this.report(source, nowhere, (error as Error).message);
        }
        if (source.path.endsWith('.component')) {
            if (program.body.length)
                this.report(source, program.body[0].span, 'Definition sources contain declarations only');
            return program.definitions.forEach(definition =>
                this.definition({ ...definition, id: `vault/${definition.id}` }),
            );
        }
        if (program.definitions.length)
            this.report(source, nowhere, 'This source declares components; put definitions in the components folder');
        this.view(program.body, source, {
            vars: new Set(['host']),
            states: [],
            slots: {},
            imports: program.imports,
            namespace: 'vault',
            open: false,
        });
    }

    definition(definition: Definition): void {
        const namespace = namespaceOf(definition),
            source = definition.source;
        const ambient: Scope = {
            vars: new Set(['host']),
            states: [],
            slots: {},
            imports: definition.imports,
            namespace,
            open: false,
        };
        if (definition.preset) {
            const chain = this.chain(definition);
            if (!chain)
                return this.report(
                    source,
                    this.declaration(definition),
                    `Unknown component ${definition.preset}, or a preset cycle through it`,
                );
            const component = chain[chain.length - 1];
            for (const [name, value] of Object.entries(definition.bindings ?? {})) {
                this.value(value, source, ambient);
                const arg = component.args[name];
                if (!arg) this.report(source, value.span, `Unknown argument ${name} on ${component.id}`);
                else this.conform(component, name, arg, this.constant(value, ambient), source, value.span);
            }
            return;
        }
        for (const [name, arg] of Object.entries(definition.args)) {
            for (const type of [arg.type, ...Object.values(arg.params)])
                if (!this.knows(type, definition.imports, namespace))
                    this.report(source, this.declaration(definition, name), `Unknown type ${type}`);
            if (arg.default?.kind === 'value') {
                this.value(arg.default.value, source, ambient);
                this.conform(
                    definition,
                    name,
                    arg,
                    this.constant(arg.default.value, ambient),
                    source,
                    arg.default.value.span,
                );
            }
        }
        const scope: Scope = {
            ...bind(ambient, 'args'),
            definition,
            slots: Object.fromEntries(
                Object.entries(definition.args)
                    .filter(([, arg]) => arg.type === 'view')
                    .map(([name, arg]) => [name, arg.params]),
            ),
        };
        for (const arg of Object.values(definition.args)) {
            if (arg.default?.kind === 'view')
                this.view(arg.default.body, source, bind(scope, ...Object.keys(arg.params)));
            if (arg.default?.kind === 'action') this.action(arg.default.body, source, bind(scope, 'event'));
        }
        this.view(definition.body, source, scope);
    }

    /** A cycle of definitions calling each other fails wherever it is reached, so every call on one is reported. */
    cycles(): void {
        for (const [from, edges] of this.calls)
            for (const edge of edges) {
                const path = this.path(edge.to, from);
                if (path) this.report(edge.source, edge.span, `Definition cycle: ${[from, ...path].join(' → ')}`);
            }
    }

    private path(from: string, to: string): string[] | undefined {
        const previous = new Map<string, string | null>([[from, null]]),
            queue = [from];
        while (queue.length) {
            const at = queue.shift()!;
            if (at === to) {
                const path = [at];
                for (let step = previous.get(at); step; step = previous.get(step)) path.unshift(step);
                return path;
            }
            for (const edge of this.calls.get(at) ?? [])
                if (!previous.has(edge.to)) {
                    previous.set(edge.to, at);
                    queue.push(edge.to);
                }
        }
        return undefined;
    }

    private view(terms: Term[], source: Source, outer: Scope): void {
        const scope = bind(outer);
        for (const term of terms) {
            switch (term.kind) {
                case 'read':
                case 'let':
                    if (scope.vars.has(term.name)) this.report(source, term.span, `Duplicate binding ${term.name}`);
                    if (term.kind === 'let') this.value(term.value, source, scope);
                    else {
                        if (
                            this.registry.find(
                                term.resource,
                                scope.imports,
                                scope.namespace,
                                undefined,
                                'resources',
                            ) === undefined
                        )
                            this.report(source, term.span, `Unknown resource ${term.resource}`);
                        this.values(term.args, source, scope);
                    }
                    scope.vars.add(term.name);
                    break;
                case 'native':
                    break;
                case 'text':
                    this.value(term.value, source, scope);
                    break;
                case 'choose':
                    this.value(term.when, source, scope);
                    this.view(term.yes, source, scope);
                    this.view(term.no, source, scope);
                    break;
                case 'each': {
                    this.value(term.items, source, scope);
                    const inner = bind(scope, term.as, term.index);
                    this.value(term.key, source, inner);
                    this.view(term.children, source, inner);
                    break;
                }
                case 'state':
                    if (term.home.kind === 'cell') this.value(term.home.initial, source, scope);
                    else {
                        this.value(term.home.handle, source, scope);
                        if (term.home.initial) this.value(term.home.initial, source, scope);
                    }
                    this.view(term.children, source, {
                        ...bind(scope, term.name, 'state'),
                        states: [...scope.states, term.name],
                    });
                    break;
                case 'boundary':
                    this.value(term.retain, source, scope);
                    this.view(term.body, source, scope);
                    for (const fallback of [term.pending, term.error])
                        if (fallback) this.view(fallback, source, bind(scope, 'error'));
                    break;
                case 'slot':
                    this.slot(term, source, scope);
                    break;
                case 'host':
                    this.values(term.props, source, scope);
                    this.values(term.styles, source, scope);
                    break;
                case 'call':
                    this.call(term, source, scope);
                    break;
                case 'element':
                    this.element(term, source, scope);
                    break;
                default:
                    this.report(source, term.span, `${term.kind} is not a view term`);
            }
        }
    }

    private action(terms: Term[], source: Source, outer: Scope): void {
        let scope = outer;
        for (const term of terms) {
            if (term.kind === 'then') scope = bind(scope, term.as);
            else if (term.kind === 'choose') {
                this.value(term.when, source, scope);
                this.action(term.yes, source, scope);
                this.action(term.no, source, scope);
            } else if (term.kind !== 'invoke')
                this.report(source, term.span, 'Action body requires Invoke, Choose or Then');
            else if (term.target.kind === 'action') this.value(term.target.value, source, scope);
            else {
                if (
                    this.registry.find(term.target.name, scope.imports, scope.namespace, undefined, 'commands') ===
                    undefined
                )
                    this.report(source, term.span, `Unknown command ${term.target.name}`);
                this.values(term.target.args, source, scope);
            }
        }
    }

    private slot(term: Extract<Term, { kind: 'slot' }>, source: Source, scope: Scope): void {
        this.values(term.args, source, scope);
        if (term.target.kind === 'view') return this.value(term.target.value, source, scope);
        const name = term.target.name,
            declared = scope.slots[name];
        if (!declared) return this.report(source, term.span, 'Slot requires a view-typed argument');
        for (const param of Object.keys(term.args))
            if (!(param in declared))
                this.report(
                    source,
                    term.args[param].span,
                    `Slot ${name} passes ${param}, which its Arg does not declare with let:${param}`,
                );
        for (const [param, type] of Object.entries(declared)) {
            const given = term.args[param],
                value = given ? this.constant(given, scope) : { value: undefined };
            if (value && this.rejects(type, value.value, scope.imports, scope.namespace))
                this.report(source, given?.span ?? term.span, `Slot parameter ${param} requires ${type}`);
        }
    }

    private element(term: Element, source: Source, scope: Scope): void {
        this.values(term.props, source, scope);
        this.values(term.styles, source, scope);
        if (term.leave) {
            this.value(term.leave.leave, source, scope);
            this.value(term.leave.linger, source, scope);
        }
        this.handlers(term, source, scope);
        this.view(
            term.children.filter(child => child.kind !== 'on'),
            source,
            scope,
        );
    }

    private call(term: Call, source: Source, scope: Scope): void {
        this.values(term.args, source, scope);
        if (term.dynamic) {
            this.value(term.dynamic.component, source, scope);
            this.value(term.dynamic.args, source, scope);
        }
        const actions = this.handlers(term, source, scope);
        const templates = term.children.filter((child): child is Template => child.kind === 'template');
        const content = term.children.filter(child => child.kind !== 'on' && child.kind !== 'template');
        for (const template of templates)
            if (template.name in term.args) this.report(source, template.span, `Duplicate slot ${template.name}`);
        if (content.length && 'content' in term.args) this.report(source, content[0].span, 'Duplicate content slot');
        for (const action of actions)
            if (action.event in term.args) this.report(source, action.span, `Duplicate argument ${action.event}`);

        const name = term.dynamic ? this.constant(term.dynamic.component, scope)?.value : term.name;
        const id = typeof name === 'string' ? this.registry.find(name, scope.imports, scope.namespace) : undefined;
        if (!term.dynamic && id === undefined) this.report(source, term.span, `Unknown component ${term.name}`);
        const chain = id === undefined ? undefined : this.chain(this.registry.definitions.get(id)!);
        const callee = term.dynamic ? undefined : chain?.[chain.length - 1];
        const closures: [string, 'view' | 'action', Term[], Span][] = [
            ...templates.map((template): [string, 'view', Term[], Span] => [
                template.name,
                'view',
                template.children,
                template.span,
            ]),
            ...(content.length
                ? [['content', 'view', content, content[0].span] as [string, 'view', Term[], Span]]
                : []),
            ...actions.map((action): [string, 'action', Term[], Span] => [
                action.event,
                'action',
                action.children,
                action.span,
            ]),
        ];
        for (const [name, sort, body] of closures)
            if (sort === 'view') {
                const arg = callee?.args[name];
                this.view(
                    body,
                    source,
                    arg?.type === 'view'
                        ? bind(scope, ...Object.keys(arg.params))
                        : arg?.type === 'verbatim'
                          ? scope
                          : { ...scope, open: true },
                );
            }
        if (!callee) return;
        if (scope.definition)
            this.calls.set(scope.definition.id, [
                ...(this.calls.get(scope.definition.id) ?? []),
                { to: callee.id, source, span: term.span },
            ]);

        const bound = chain!.slice(0, -1).flatMap(preset => Object.keys(preset.bindings ?? {}));
        for (const [name, value] of Object.entries(term.args))
            if (!(name in callee.args)) this.report(source, value.span, `Unknown argument ${name} on ${callee.id}`);
        for (const [name, , , span] of closures)
            if (!(name in callee.args)) this.report(source, span, `Unknown argument ${name} on ${callee.id}`);
        const supplied = new Set([...Object.keys(term.args), ...closures.map(([name]) => name), ...bound]);
        for (const [name, arg] of Object.entries(callee.args)) {
            if (arg.required && !arg.default && !supplied.has(name))
                this.report(source, term.span, `Missing argument ${name} on ${callee.id}`);
            const given = term.args[name];
            if (given) this.conform(callee, name, arg, this.constant(given, scope), source, given.span);
        }
        for (const [name, sort, body, span] of closures) {
            const arg = callee.args[name];
            if (!arg) continue;
            const closure = new Closure(sort, body, { vars: {}, imports: scope.imports, namespace: scope.namespace });
            this.conform(callee, name, arg, { value: closure }, source, span);
        }
    }

    /** The On children of an element or call, each checked as an action; the ones a call passes as its arguments. */
    private handlers(term: Call | Element, source: Source, scope: Scope): On[] {
        const handlers = term.children.filter((child): child is On => child.kind === 'on'),
            seen = new Set<string>();
        for (const handler of handlers) {
            if (seen.has(handler.event)) this.report(source, handler.span, `Duplicate action ${handler.event}`);
            seen.add(handler.event);
            if (handler.prevent && term.kind === 'call')
                this.report(source, handler.span, 'default="prevent" is for an On of a native element');
            if (handler.when) this.value(handler.when, source, scope);
            this.action(handler.children, source, bind(scope, 'event'));
        }
        return handlers;
    }

    /** A definition and the presets it binds through, as the evaluator follows them; undefined when one does not resolve or they loop. */
    private chain(called: Definition): Definition[] | undefined {
        const chain = [called];
        for (let definition = called; definition.preset;) {
            const id = this.registry.find(definition.preset, definition.imports, namespaceOf(definition));
            if (id === undefined) return undefined;
            definition = this.registry.definitions.get(id)!;
            if (chain.includes(definition)) return undefined;
            chain.push(definition);
        }
        return chain;
    }

    /** Reports a value given to an Arg that its type refuses, when the value is known before the call runs. */
    private conform(
        definition: Definition,
        name: string,
        arg: Arg,
        given: { value: unknown } | undefined,
        source: Source,
        span: Span,
    ): void {
        if (!given || given.value == null) return;
        if (arg.type === 'verbatim') {
            try {
                verbatim(given.value, `${definition.id}.${name}`);
            } catch (error) {
                this.report(source, span, (error as Error).message);
            }
        } else if (this.rejects(arg.type, given.value, definition.imports, namespaceOf(definition)))
            this.report(source, span, `${definition.id}.${name} requires ${arg.type}`);
    }

    /** Whether a type refuses a value; a type that does not resolve refuses nothing here, since its Arg reports it. */
    private rejects(type: string, value: unknown, imports: Record<string, string>, namespace: string): boolean {
        try {
            return !this.registry.validate(type, value, imports, namespace);
        } catch {
            return false;
        }
    }

    private knows(type: string, imports: Record<string, string>, namespace: string): boolean {
        if (this.registry.find(type, imports, namespace, undefined, 'schemas') !== undefined) return true;
        try {
            this.registry.validate(type, undefined, imports, namespace);
            return true;
        } catch {
            return false;
        }
    }

    /** A value that reads no binding, as it evaluates; undefined when it reads one or fails. */
    private constant(value: Value, scope: Scope): { value: unknown } | undefined {
        if (
            value.kind === 'expression' &&
            value.code.usage.references.some(path => path !== 'null' && path !== 'undefined')
        )
            return undefined;
        return this.registry.constant(value, scope.imports, scope.namespace);
    }

    private values(values: Record<string, Value>, source: Source, scope: Scope): void {
        for (const value of Object.values(values)) this.value(value, source, scope);
    }

    private value(value: Value, source: Source, scope: Scope): void {
        if (value.kind === 'literal') return;
        const report = (message: string) => this.report(source, value.span, message);
        for (const path of value.code.usage.references) {
            if (path === 'null' || path === 'undefined') continue;
            const [name, ...members] = path.split('.'),
                member = members[0];
            if (members.some(part => ['__proto__', 'prototype', 'constructor'].includes(part)))
                report('Prototype access is not an expression operation');
            if (name === 'fm') {
                if (!member) report('fm is read by property: fm.name');
                continue;
            }
            if (!scope.vars.has(name)) {
                if (!scope.open) report(`Unknown binding ${name}`);
                continue;
            }
            if (name === 'args' && member !== undefined && scope.definition && !(member in scope.definition.args))
                report(`${scope.definition.id} has no argument ${member}`);
            if (name === 'state' && member !== undefined && !scope.states.includes(member))
                report(`No State ${member} encloses this`);
        }
        for (const call of value.code.usage.calls) {
            const id = this.registry.find(call.name, scope.imports, scope.namespace, undefined, 'functions');
            if (id === undefined) {
                report(`Unknown function ${call.name}`);
                continue;
            }
            const fn = this.registry.functions.get(id)!;
            if (!fn.rest && call.arity > fn.parameters.length)
                report(`Too many function arguments: ${call.name} takes ${fn.parameters.length}`);
        }
    }

    /** Where a definition, or one of its Args, is declared in its source. */
    private declaration(definition: Definition, arg?: string): Span {
        const source = definition.source;
        if (!this.declarations.has(source))
            this.declarations.set(
                source,
                parseMarkup(source).children.filter((node): node is MarkupElement => node.kind === 'element'),
            );
        const named = (node: MarkupElement, name: string) =>
            node.attributes.some(attr => attr.name === 'name' && attr.value.text === name);
        const declared = this.declarations
            .get(source)!
            .find(
                node =>
                    ['Component', 'Preset'].includes(node.name) &&
                    named(node, definition.id.slice(definition.id.indexOf('/') + 1)),
            );
        const argument =
            arg === undefined
                ? undefined
                : declared?.children.find(
                      (node): node is MarkupElement =>
                          node.kind === 'element' && node.name === 'Arg' && named(node, arg),
                  );
        return (argument ?? declared)?.span ?? nowhere;
    }

    private report(source: Source, span: Span, message: string): void {
        const error = new SourceError(source, span, message);
        this.problems.push({ file: source.path, line: error.line, column: error.column, message });
    }

    private found(error: SourceError): void {
        this.problems.push({
            file: error.source.path,
            line: error.line,
            column: error.column,
            message: error.message.slice(`${error.source.path}:${error.line}:${error.column}: `.length),
        });
    }
}
