import { same } from '../kernel/cell';
import { Resource, Sink } from '../kernel/resources';
import { Definition, Value } from '../authoring/terms';
import { Registry } from './registry';

/** An argument as plain data: its type, whether it is required, and its default when that is a constant. */
export interface CatalogArg {
    name: string;
    type: string;
    required: boolean;
    default?: unknown;
}
/**
 * A registered definition as plain data: its id, the name a note's call reaches it by, the title a person sees it by (its own, else that name), its
 * icon, description and arguments through its presets, and whether a person can place it on its own from a picker.
 */
export interface CatalogEntry {
    id: string;
    name: string;
    title: string;
    icon: string | null;
    description: string | null;
    args: CatalogArg[];
    placeable: boolean;
}

/** The catalog of definitions, published again whenever one is registered, replaced or removed. */
export function catalog(registry: Registry): Resource<void, CatalogEntry[]> {
    return {
        key: () => '',
        equal: same,
        open(_input, sink, lifetime) {
            registry.revision.read.open(
                undefined,
                Sink.contramap(sink, () => catalogOf(registry)),
                lifetime,
            );
        },
    };
}

/** Every registered definition as plain data, in the order of the titles a person sees. */
export function catalogOf(registry: Registry): CatalogEntry[] {
    return [...registry.definitions.values()]
        .map(definition => entry(registry, definition))
        .sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The entry of the definition a call by `name` reaches, if one is registered. */
export function catalogEntry(registry: Registry, name: string): CatalogEntry | undefined {
    const id = registry.find(name, {});
    return id === undefined ? undefined : entry(registry, registry.definitions.get(id)!);
}

function entry(registry: Registry, definition: Definition): CatalogEntry {
    const [namespace, bare] = split(definition.id);
    const chain = [definition];
    for (let def = definition; def.preset;)
        chain.push((def = registry.definitions.get(registry.resolve(def.preset, def.imports, split(def.id)[0]))!));
    const component = chain[chain.length - 1],
        bound = chain.slice(0, -1).reverse();
    const args = Object.entries(component.args).map(([name, arg]): CatalogArg => {
        const binding = bound.reduce<{ value: Value; owner: Definition } | undefined>(
            (found, preset) => (preset.bindings?.[name] ? { value: preset.bindings[name], owner: preset } : found),
            arg.default?.kind === 'value' ? { value: arg.default.value, owner: component } : undefined,
        );
        const fixed = binding && registry.constant(binding.value, binding.owner.imports, split(binding.owner.id)[0]);
        return { name, type: arg.type, required: arg.required, ...(fixed ? { default: fixed.value } : {}) };
    });
    const name = registry.find(bare, {}) === definition.id ? bare : `${namespace}:${bare}`;
    return {
        id: definition.id,
        name,
        title: definition.title ?? name,
        icon: chain.find(def => def.icon)?.icon ?? null,
        description: chain.find(def => def.description)?.description ?? null,
        args,
        placeable: !chain.some(def => def.part),
    };
}

const split = (id: string): [string, string] => {
    const at = id.indexOf('/');
    return [id.slice(0, at), id.slice(at + 1)];
};
