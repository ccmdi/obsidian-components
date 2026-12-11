import { emptyExpansion, enterDefinition, invokeClosure } from './expansion';
import { isTruthy } from '../expression';
import { SourceError } from '../authoring/source';
import { Definition, Leave, Term, Value } from '../authoring/terms';
import { absent, Cell, Conflict, Handle, Patch } from '../kernel/cell';
import { PassContext } from '../kernel/mount';
import { Registry } from './registry';
import { Location, Resource } from '../kernel/resources';
import { Closure, empty, Environment, Model, rendersContent } from './model';

class Pending {}
export interface NoteProperty {
    path: string;
    property: string;
}
/** `properties` backs the reserved `fm` binding: each `fm.name` is a tracked read of one property of the host note. */
export interface EvaluationHost {
    context(element: HTMLElement): Resource<void, Record<string, unknown>>;
    properties: Resource<NoteProperty, unknown>;
}
export class Evaluator {
    constructor(
        readonly registry: Registry,
        private properties: EvaluationHost['properties'],
        private retained = new Retained(),
        private state?: StatePass,
    ) {}
    prepare(render: (evaluation: Evaluator) => Model[]): PreparedView {
        const state = new StatePass(this.retained);
        const models = render(new Evaluator(this.registry, this.properties, this.retained, state));
        return { models, accept: () => state.accept(allReady(models)) };
    }

    value(value: Value, env: Environment, pass: PassContext): unknown {
        if (value.kind === 'literal') return value.value;
        return value.code.evaluate(
            path => {
                if (path === 'null') return null;
                if (path === 'undefined') return undefined;
                const [name, ...members] = path.split('.');
                if (members.some(part => ['__proto__', 'prototype', 'constructor'].includes(part)))
                    throw new Error('Prototype access is not an expression operation');
                let current = name === 'fm' ? this.property(members.shift(), env, pass) : this.binding(name, env);
                for (const part of members)
                    current = current == null ? undefined : (current as Record<string, unknown>)[part];
                return current;
            },
            (name, args) => this.registry.function(name, env.imports, env.namespace, pass)(args),
        );
    }
    private binding(name: string, env: Environment): unknown {
        if (!Object.prototype.hasOwnProperty.call(env.vars, name)) throw new Error(`Unknown binding ${name}`);
        const value = env.vars[name];
        if (value instanceof Pending) throw value;
        return value;
    }
    private property(property: string | undefined, env: Environment, pass: PassContext): unknown {
        if (!property) throw new Error('fm is read by property: fm.name');
        const path = (env.vars.host as { path?: unknown } | undefined)?.path;
        if (typeof path !== 'string') throw new Error('fm requires a host note');
        return this.read(this.properties, { path, property }, pass);
    }
    read<I, T>(resource: Resource<I, T>, input: I, pass: PassContext): T {
        const snapshot = pass.read(resource, input);
        if (snapshot.status === 'pending') throw new Pending();
        if (snapshot.status === 'failed') throw snapshot.error;
        return snapshot.value;
    }
    values(args: Record<string, Value>, env: Environment, pass: PassContext): Record<string, unknown> {
        return Object.fromEntries(Object.entries(args).map(([key, value]) => [key, this.value(value, env, pass)]));
    }
    /** A definition and the presets it binds through, outermost first; the last is the component that renders. */
    private chain(called: Definition, pass: PassContext): Definition[] {
        const chain = [called];
        for (let def = called; def.preset;) {
            def = this.registry.definitions.get(
                this.registry.resolve(def.preset, def.imports, def.id.split('/')[0], pass),
            )!;
            if (chain.includes(def))
                throw new Error(`Definition cycle: ${[...chain, def].map(link => link.id).join(' → ')}`);
            chain.push(def);
        }
        return chain;
    }
    /** What a call supplies once each preset's bindings stand in for what it leaves out. */
    private supplied(
        chain: Definition[],
        given: Record<string, unknown>,
        env: Environment,
        pass: PassContext,
    ): Record<string, unknown> {
        return chain.slice(0, -1).reduce((supplied, preset) => {
            const lexical = { ...env, imports: preset.imports, namespace: preset.id.split('/')[0] };
            return {
                ...Object.fromEntries(
                    Object.entries(preset.bindings ?? {}).map(([key, value]) => [
                        key,
                        this.value(value, lexical, pass),
                    ]),
                ),
                ...supplied,
            };
        }, given);
    }
    /** Presets and defaults see only the host, never the bindings around the call. */
    definition(
        called: Definition,
        given: Record<string, unknown>,
        env: Environment,
        pass: PassContext,
    ): { body: Term[]; env: Environment } {
        const ambient = { ...env, vars: { host: env.vars.host } };
        const chain = this.chain(called, pass),
            def = chain[chain.length - 1],
            supplied = this.supplied(chain, given, ambient, pass);
        const lexical = { ...ambient, imports: def.imports, namespace: def.id.split('/')[0] };
        for (const key of Object.keys(supplied))
            if (!(key in def.args)) throw new Error(`Unknown argument ${key} on ${def.id}`);
        const args: Record<string, unknown> = {};
        const slots = Object.fromEntries(
            Object.entries(def.args)
                .filter(([, arg]) => arg.type === 'view')
                .map(([name, arg]) => [name, arg.params]),
        );
        const callee: Environment = {
            vars: { args, host: env.vars.host },
            imports: def.imports,
            namespace: lexical.namespace,
            expansion: enterDefinition(env.expansion ?? emptyExpansion, def.id),
            slots,
        };
        for (const [name, schema] of Object.entries(def.args)) {
            const present = Object.prototype.hasOwnProperty.call(supplied, name) && supplied[name] != null;
            if (!present && schema.required && !schema.default)
                throw new Error(`Missing argument ${name} on ${def.id}`);
            const value = present
                ? schema.type === 'verbatim'
                    ? verbatim(supplied[name], `${def.id}.${name}`)
                    : supplied[name]
                : schema.default
                  ? schema.default.kind === 'value'
                      ? this.value(schema.default.value, lexical, pass)
                      : new Closure(schema.default.kind, schema.default.body, callee)
                  : schema.type === 'action' || schema.type === 'view'
                    ? empty(schema.type, callee)
                    : undefined;
            if (value === undefined && schema.required) throw new Error(`Missing argument ${name} on ${def.id}`);
            if (
                value !== undefined &&
                !this.registry.validate(schema.type, value, def.imports, lexical.namespace, pass)
            )
                throw new Error(`${def.id}.${name} requires ${schema.type}`);
            args[name] = value;
        }
        return { body: def.body, env: callee };
    }
    body(terms: Term[], environment: Environment, pass: PassContext, prefix: string): Model[] {
        const env = { ...environment, vars: { ...environment.vars } };
        const result: Model[] = [];
        let pending: Pending | undefined;
        for (const term of terms) {
            const key = `${prefix}/${term.id}`;
            try {
                if (term.kind === 'read' || term.kind === 'let') {
                    const name = term.name;
                    if (Object.prototype.hasOwnProperty.call(env.vars, name))
                        throw new Error(`Duplicate binding ${name}`);
                    try {
                        if (term.kind === 'read') {
                            const resource = this.registry.lookup(
                                'resources',
                                term.resource,
                                env.imports,
                                env.namespace,
                                pass,
                            );
                            env.vars[name] = this.read(resource, this.values(term.args, env, pass), pass);
                        } else env.vars[name] = this.value(term.value, env, pass);
                    } catch (error) {
                        if (!(error instanceof Pending)) throw error;
                        env.vars[name] = error;
                        pending = error;
                    }
                    continue;
                }
                if (pending) throw pending;
                if (term.kind === 'native') {
                    const driver = this.registry.lookup('elements', term.driver, env.imports, env.namespace, pass),
                        props = this.value(term.props, env, pass) as Record<string, unknown>;
                    const content = props.content instanceof Closure ? props.content : undefined;
                    const children = content
                        ? this.body(content.body, { ...content.env, expansion: invokeClosure(env, content) }, pass, key)
                        : [];
                    result.push(
                        'make' in driver
                            ? { kind: 'dom', key, driver, props, children }
                            : { kind: 'layer', key, driver, props, children },
                    );
                } else if (term.kind === 'text')
                    result.push({ kind: 'text', key, text: String(this.value(term.value, env, pass) ?? '') });
                else if (term.kind === 'choose') {
                    result.push(
                        ...this.body(isTruthy(this.value(term.when, env, pass)) ? term.yes : term.no, env, pass, key),
                    );
                } else if (term.kind === 'each') {
                    const items = this.value(term.items, env, pass),
                        name = term.as;
                    if (!Array.isArray(items)) throw new Error('Each items must be a list');
                    const keys = new Set<string>();
                    items.forEach((item, index) => {
                        const scoped = { ...env, vars: { ...env.vars, [name]: item, [term.index]: index } };
                        const raw = this.value(term.key, scoped, pass);
                        if (!['number', 'string'].includes(typeof raw))
                            throw new Error('Each key must be a string or number');
                        const childKey = JSON.stringify([typeof raw, raw]);
                        if (keys.has(childKey)) throw new Error(`Duplicate Each key ${raw}`);
                        keys.add(childKey);
                        result.push(...this.body(term.children, scoped, pass, `${key}:${childKey}`));
                    });
                } else if (term.kind === 'state') {
                    const name = term.name,
                        home = term.home;
                    if (!this.state) throw new Error('State requires a prepared evaluation');
                    let value: unknown, handle: Handle;
                    if (home.kind === 'cell') {
                        const cell = this.state.cell(key, () => this.value(home.initial, env, pass));
                        value = this.read(cell.read, undefined, pass);
                        handle = cell.handle();
                    } else {
                        handle = this.value(home.handle, env, pass) as Handle;
                        if (!handle?.location?.commit) throw new Error('State in requires a Location handle');
                        const initial =
                            absent(handle.value) && home.initial ? this.value(home.initial, env, pass) : undefined;
                        if (!absent(initial)) this.state.seed(handle, initial);
                        value = absent(initial) ? handle.value : initial;
                    }
                    result.push(
                        ...this.body(
                            term.children,
                            {
                                ...env,
                                vars: {
                                    ...env.vars,
                                    [name]: value,
                                    state: { ...((env.vars.state as object) ?? {}), [name]: handle },
                                },
                            },
                            pass,
                            key,
                        ),
                    );
                } else if (term.kind === 'boundary')
                    result.push(this.boundary(key, term, env, pass, () => this.body(term.body, env, pass, key)));
                else if (term.kind === 'slot') {
                    const target = term.target,
                        params = this.values(term.args, env, pass);
                    const closure =
                        target.kind === 'view'
                            ? this.value(target.value, env, pass)
                            : (env.vars.args as Record<string, unknown> | undefined)?.[target.name];
                    if (!(closure instanceof Closure) || closure.sort !== 'view')
                        throw new Error(
                            target.kind === 'view'
                                ? 'Slot view requires a view value'
                                : 'Slot requires a view-typed argument',
                        );
                    if (target.kind === 'arg') {
                        const declared = env.slots?.[target.name];
                        if (!declared) throw new Error('Slot requires a view-typed argument');
                        for (const name of Object.keys(params))
                            if (!(name in declared))
                                throw new Error(
                                    `Slot ${target.name} passes ${name}, which its Arg does not declare with let:${name}`,
                                );
                        for (const [name, type] of Object.entries(declared))
                            if (
                                !this.registry.validate(
                                    type,
                                    params[name],
                                    closure.env.imports,
                                    closure.env.namespace,
                                    pass,
                                )
                            )
                                throw new Error(`Slot parameter ${name} requires ${type}`);
                    }
                    result.push(
                        ...this.body(
                            closure.body,
                            {
                                ...closure.env,
                                vars: { ...closure.env.vars, ...params },
                                expansion: invokeClosure(env, closure),
                            },
                            pass,
                            key,
                        ),
                    );
                } else if (term.kind === 'host')
                    result.push({
                        kind: 'host',
                        key,
                        props: this.values(term.props, env, pass),
                        styles: this.values(term.styles, env, pass),
                    });
                else if (term.kind === 'call' || term.kind === 'element') {
                    const attrs = this.values(term.kind === 'call' ? term.args : term.props, env, pass),
                        actions: Record<string, Closure> = {},
                        prevent: string[] = [],
                        children: Term[] = [];
                    for (const child of term.children) {
                        if (child.kind === 'on') {
                            const name = child.event;
                            if (actions[name]) throw new Error(`Duplicate action ${name}`);
                            if (child.prevent && term.kind === 'call')
                                throw new Error('default="prevent" is for an On of a native element');
                            if (!child.when || isTruthy(this.value(child.when, env, pass))) {
                                actions[name] = new Closure('action', child.children, env);
                                if (child.prevent) prevent.push(name);
                            }
                        } else if (child.kind === 'template' && term.kind === 'call') {
                            const name = child.name;
                            if (name in attrs) throw new Error(`Duplicate slot ${name}`);
                            attrs[name] = new Closure('view', child.children, env);
                        } else children.push(child);
                    }
                    if (term.kind === 'call') {
                        if (children.length) {
                            if ('content' in attrs) throw new Error('Duplicate content slot');
                            attrs.content = new Closure('view', children, env);
                        }
                        for (const [name, action] of Object.entries(actions)) {
                            if (name in attrs) throw new Error(`Duplicate argument ${name}`);
                            attrs[name] = action;
                        }
                        const supplied = term.dynamic ? this.value(term.dynamic.args, env, pass) : {};
                        if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied))
                            throw new Error('Call args must be a record');
                        for (const [name, value] of Object.entries(supplied)) {
                            if (name in attrs || ['__proto__', 'prototype', 'constructor'].includes(name))
                                throw new Error(`Invalid argument ${name}`);
                            attrs[name] = value;
                        }
                        const name = term.dynamic ? this.value(term.dynamic.component, env, pass) : term.name;
                        if (typeof name !== 'string' || !name) throw new Error('Call requires a component name');
                        const id = this.registry.resolve(name, env.imports, env.namespace, pass),
                            instance = `${key}:${id}`;
                        result.push(
                            this.boundary(instance, term, env, pass, () => {
                                const callee = this.definition(this.registry.definitions.get(id)!, attrs, env, pass);
                                return this.body(callee.body, callee.env, pass, instance);
                            }),
                        );
                    } else {
                        const content = this.body(children, env, pass, key);
                        if (term.empty === 'keep' || rendersContent(content))
                            result.push({
                                kind: 'element',
                                key,
                                tag: term.tag,
                                props: attrs,
                                styles: this.values(term.styles, env, pass),
                                children: content,
                                actions,
                                prevent,
                                origin: term,
                                ...this.leaving(term, env, pass),
                            });
                    }
                } else throw new Error(`${term.kind} is not a view term`);
            } catch (error) {
                if (error instanceof Pending || error instanceof SourceError) throw error;
                throw new SourceError(term.source, term.span, (error as Error).message);
            }
        }
        if (pending) throw pending;
        return result;
    }
    boundary(key: string, origin: Term, env: Environment, pass: PassContext, render: () => Model[]): Model {
        try {
            return { kind: 'boundary', key, status: 'ready', retain: true, children: render() };
        } catch (error) {
            const pending = error instanceof Pending,
                declared = origin.kind === 'boundary' ? origin : undefined,
                fallback = pending ? declared?.pending : declared?.error;
            const message = pending
                ? 'Loading'
                : error instanceof SourceError
                  ? error.message
                  : new SourceError(origin.source, origin.span, (error as Error).message).message;
            const scoped = { ...env, vars: { ...env.vars, error: { message } } };
            return {
                kind: 'boundary',
                key,
                status: pending ? 'pending' : 'failed',
                retain: declared ? this.value(declared.retain, env, pass) !== false : true,
                children: fallback
                    ? this.body(fallback, scoped, pass, `${key}/fallback`)
                    : pending
                      ? []
                      : [failure(key, message, origin)],
            };
        }
    }
    /** How an element leaves, when it declares a class to leave with: that one class name and how many ms it lingers. */
    private leaving(
        term: Extract<Term, { kind: 'element' }>,
        env: Environment,
        pass: PassContext,
    ): { leave?: Leave<string, number> } {
        const leave = term.leave && this.value(term.leave.leave, env, pass);
        if (!term.leave || leave == null) return {};
        const linger = this.value(term.leave.linger, env, pass);
        if (typeof leave !== 'string' || !/^[\w-]+$/.test(leave)) throw new Error('leave requires one class name');
        if (typeof linger !== 'number' || !Number.isFinite(linger) || linger < 0)
            throw new Error('linger requires a duration in ms');
        return { leave: { leave, linger } };
    }
    /** `acting` runs synchronously before the first command, so a caller knows the event was handled. */
    async action(
        closure: Closure,
        event: Record<string, unknown>,
        pass: PassContext,
        acting: () => void = () => {},
        parent: Environment = { ...closure.env, expansion: emptyExpansion },
    ): Promise<unknown> {
        let env: Environment = {
                ...closure.env,
                vars: { ...closure.env.vars, event },
                expansion: invokeClosure(parent, closure),
            },
            result: unknown;
        for (const term of closure.body) {
            if (term.kind === 'then') {
                env = { ...env, vars: { ...env.vars, [term.as]: result } };
                continue;
            }
            if (term.kind === 'choose') {
                const nodes = isTruthy(this.value(term.when, env, pass)) ? term.yes : term.no;
                result = await this.action(new Closure('action', nodes, env), event, pass, acting, env);
                continue;
            }
            if (term.kind !== 'invoke')
                throw new SourceError(term.source, term.span, 'Action body requires Invoke, Choose or Then');
            if (term.target.kind === 'action') {
                const action = this.value(term.target.value, env, pass) as Closure;
                if (action?.sort !== 'action') throw new Error('Invoke action requires an action value');
                result = await this.action(action, event, pass, acting, env);
            } else {
                const command = this.registry.lookup('commands', term.target.name, env.imports, env.namespace, pass);
                acting();
                result = await command(this.values(term.target.args, env, pass), { event });
            }
        }
        return result;
    }
}

/** `accept` returns the writes giving empty Locations their State's initial value; one that finds its Location written meanwhile has nothing left to do. */
export interface PreparedView {
    models: Model[];
    accept(): Promise<number>[];
}
/** What a block's State keeps across passes: its cells by key, and the Locations it has given an initial value. */
class Retained {
    readonly cells = new Map<string, Cell>();
    readonly seeded = new WeakSet<Location<unknown, Patch>>();
}
/** Reachability belongs to a candidate; discarded candidates cannot sweep retained state, nor seed a Location. */
class StatePass {
    readonly selected = new Map<string, Cell>();
    private seeds = new Map<Location<unknown, Patch>, { handle: Handle; value: unknown }>();
    constructor(private retained: Retained) {}
    cell(key: string, initial: () => unknown): Cell {
        let cell = this.selected.get(key) ?? this.retained.cells.get(key);
        if (!cell) cell = new Cell(initial());
        this.selected.set(key, cell);
        return cell;
    }
    seed(handle: Handle, value: unknown): void {
        this.seeds.set(handle.location, { handle, value });
    }
    accept(ready: boolean): Promise<number>[] {
        if (ready) this.retained.cells.clear();
        for (const [key, cell] of this.selected) this.retained.cells.set(key, cell);
        return [...this.seeds.values()]
            .filter(({ handle }) => !this.retained.seeded.has(handle.location))
            .map(({ handle, value }) => {
                this.retained.seeded.add(handle.location);
                return handle.location.commit(handle.revision, { op: 'set', value }).catch(error => {
                    if (!(error instanceof Conflict)) throw error;
                    return handle.revision;
                });
            });
    }
}
/** The default presentation of a failed view: its diagnostic, marked as an error. */
export function failure(key: string, message: string, origin: Term): Model {
    return {
        kind: 'element',
        key: `${key}/status`,
        tag: 'html:div',
        props: { class: 'component-error', role: 'alert' },
        styles: {},
        children: [{ kind: 'text', key: `${key}/message`, text: message }],
        actions: {},
        prevent: [],
        origin,
    };
}
/** A verbatim Arg's value: a string as it is, or the children of its call when they are text alone, joined. */
export function verbatim(value: unknown, name: string): string {
    if (typeof value === 'string') return value;
    const texts =
        value instanceof Closure
            ? value.body.map(term =>
                  term.kind === 'text' && term.value.kind === 'literal' ? String(term.value.value) : null,
              )
            : [null];
    if (texts.includes(null))
        throw new Error(
            `${name} takes text as its children, written plainly or in a raw section, with no expression or element`,
        );
    return texts.join('');
}
function allReady(models: Model[]): boolean {
    return models.every(
        model =>
            (model.kind !== 'boundary' || model.status === 'ready') &&
            (!('children' in model) || allReady(model.children)),
    );
}
