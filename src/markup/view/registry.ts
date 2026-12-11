import { Cell } from '../kernel/cell';
import { Resource } from '../kernel/resources';
import { PassContext } from '../kernel/mount';
import { Definition, Value } from '../authoring/terms';
import { compile } from '../authoring/compile';
import { Source } from '../authoring/source';
import { LayerDriver, NodeDriver } from './model';
import { PureFunction, positional, pureFunctions } from '../pure';

export interface CommandContext {
    event: Record<string, unknown>;
}
export type Command = (args: Record<string, unknown>, context: CommandContext) => unknown | Promise<unknown>;
type Domain = 'definitions' | 'functions' | 'resources' | 'commands' | 'schemas' | 'elements';
export class Registry {
    readonly revision = new Cell(0);
    readonly definitions = new Map<string, Definition>();
    readonly elements = new Names<NodeDriver | LayerDriver>(id => this.changed('elements', id));
    readonly resources = new Names<Resource<any, any>>(id => this.changed('resources', id));
    readonly functions = new Names<PureFunction>(id => this.changed('functions', id));
    readonly commands = new Names<Command>(id => this.changed('commands', id));
    readonly schemas = new Names<(value: unknown) => boolean>(id => this.changed('schemas', id));
    private versions = new Map<string, Cell<number>>();
    private registrations = new Map<string, { definition: Definition; active: boolean }[]>();
    version(id: string): Cell<number> {
        let cell = this.versions.get(id);
        if (!cell) this.versions.set(id, (cell = new Cell(0)));
        return cell;
    }

    register(definition: Definition): () => void {
        let stack = this.registrations.get(definition.id);
        if (!stack) this.registrations.set(definition.id, (stack = []));
        const registration = { definition, active: true };
        stack.push(registration);
        this.definitions.set(definition.id, definition);
        this.version(definition.id).set(this.version(definition.id).value + 1);
        this.revision.set(this.revision.value + 1);
        return () => {
            if (!registration.active) return;
            registration.active = false;
            const visible = this.definitions.get(definition.id);
            const remaining = (this.registrations.get(definition.id) ?? []).filter(item => item.active);
            if (remaining.length) {
                this.registrations.set(definition.id, remaining);
                this.definitions.set(definition.id, remaining[remaining.length - 1].definition);
            } else {
                this.registrations.delete(definition.id);
                this.definitions.delete(definition.id);
            }
            if (visible === this.definitions.get(definition.id)) return;
            this.version(definition.id).set(this.version(definition.id).value + 1);
            this.revision.set(this.revision.value + 1);
        };
    }
    /** The one loader for definition sources, shipped or vault: compile, then register in a namespace. */
    install(source: Source, namespace: string): () => void {
        const program = compile(source);
        if (program.body.length) throw new Error('Definition sources contain declarations only');
        const offs = program.definitions.map(def => this.register({ ...def, id: `${namespace}/${def.id}` }));
        return () => offs.reverse().forEach(off => off());
    }
    private changed(domain: string, id: string): void {
        const cell = this.version(`${domain}:${id}`);
        cell.set(cell.value + 1);
    }
    constructor() {
        for (const [name, fn] of Object.entries(pureFunctions)) this.functions.set(`std/${name}`, fn);
    }
    constant(value: Value, imports: Record<string, string>, namespace: string): { value: unknown } | undefined {
        if (value.kind === 'literal') return { value: value.value };
        try {
            return {
                value: value.code.evaluate(
                    path => {
                        if (path === 'null') return null;
                        if (path === 'undefined') return undefined;
                        throw new Error(`${path} is not constant`);
                    },
                    (name, args) => this.function(name, imports, namespace)(args),
                ),
            };
        } catch {
            return undefined;
        }
    }
    find(
        name: string,
        imports: Record<string, string>,
        namespace = 'vault',
        pass?: PassContext,
        domain: Domain = 'definitions',
    ): string | undefined {
        const watch = (id: string) => {
            pass?.read(this.version(domain === 'definitions' ? id : `${domain}:${id}`).read, undefined);
            return id;
        };
        const candidates = name.includes(':')
            ? [name.replace(':', '/')]
            : name.includes('/')
              ? [name]
              : Object.prototype.hasOwnProperty.call(imports, name)
                ? [imports[name]]
                : [`${namespace}/${name}`, `std/${name}`];
        return candidates.find(id => this[domain].has(watch(id)));
    }
    resolve(
        name: string,
        imports: Record<string, string>,
        namespace = 'vault',
        pass?: PassContext,
        domain: Domain = 'definitions',
    ): string {
        const id = this.find(name, imports, namespace, pass, domain);
        if (id === undefined) throw new Error(`Unknown ${domain} name ${name}`);
        return id;
    }
    /** The arguments a call of `name` accepts, following its presets to the component they bind. */
    parameters(name: string): string[] | undefined {
        const seen: string[] = [];
        for (let id = this.find(name, {}); id !== undefined;) {
            if (seen.includes(id)) throw new Error(`Definition cycle: ${[...seen, id].join(' → ')}`);
            seen.push(id);
            const definition = this.definitions.get(id)!;
            if (!definition.preset) return Object.keys(definition.args);
            id = this.find(definition.preset, definition.imports, id.split('/')[0]);
        }
        return undefined;
    }
    lookup<K extends 'resources' | 'commands' | 'elements'>(
        domain: K,
        name: string,
        imports: Record<string, string>,
        namespace: string,
        pass?: PassContext,
    ): Registry[K] extends Map<string, infer V> ? V : never {
        return this[domain].get(this.resolve(name, imports, namespace, pass, domain)) as any;
    }
    function(
        name: string,
        imports: Record<string, string>,
        namespace: string,
        pass?: PassContext,
    ): (args: unknown[]) => unknown {
        const fn = this.functions.get(this.resolve(name, imports, namespace, pass, 'functions'))!;
        return args => positional(fn, args);
    }
    validate(
        type: string,
        value: unknown,
        imports: Record<string, string> = {},
        namespace = 'vault',
        pass?: PassContext,
    ): boolean {
        if (type === 'any') return true;
        if (type === 'record') return !!value && typeof value === 'object' && !Array.isArray(value);
        if (type === 'list') return Array.isArray(value);
        if (type === 'verbatim') return typeof value === 'string';
        if (type === 'view' || type === 'action') return !!value && typeof value === 'object' && value['sort'] === type;
        if (['string', 'number', 'boolean'].includes(type))
            return typeof value === type && (type !== 'number' || Number.isFinite(value));
        const check = this.schemas.get(this.resolve(type, imports, namespace, pass, 'schemas'));
        if (!check) throw new Error(`Unknown schema ${type}; named schemas must be registered through JS`);
        return check(value);
    }
}

/** Every named capability table publishes replacement and removal through the same resolver. */
class Names<T> extends Map<string, T> {
    constructor(private changed: (id: string) => void) {
        super();
    }
    set(id: string, value: T): this {
        const before = this.get(id);
        super.set(id, value);
        if (before !== value) this.changed(id);
        return this;
    }
    delete(id: string): boolean {
        const deleted = super.delete(id);
        if (deleted) this.changed(id);
        return deleted;
    }
    clear(): void {
        for (const id of [...this.keys()]) this.delete(id);
    }
    /** The one id a value is registered under. */
    idOf(value: T): string {
        const ids = [...this].filter(([, held]) => held === value).map(([id]) => id);
        if (ids.length !== 1)
            throw new Error(
                ids.length ? `Registered under several names: ${ids.join(', ')}` : 'Not registered under any name',
            );
        return ids[0];
    }
    install(entries: Record<string, T>): () => void {
        for (const [id, value] of Object.entries(entries)) this.set(id, value);
        return () => {
            for (const id of Object.keys(entries)) this.delete(id);
        };
    }
}
