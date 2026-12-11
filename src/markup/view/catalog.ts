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
/** A registered definition as plain data: its id, the name a note's call reaches it by, its description and its arguments through its presets. */
export interface CatalogEntry {
    id: string;
    name: string;
    description: string | null;
    args: CatalogArg[];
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

/** Every registered definition as plain data, in name order. */
export function catalogOf(registry: Registry): CatalogEntry[] {
    return [...registry.definitions.values()]
        .map(definition => entry(registry, definition))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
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
    return {
        id: definition.id,
        name: registry.find(bare, {}) === definition.id ? bare : `${namespace}:${bare}`,
        description: definition.description ?? null,
        args,
    };
}

const split = (id: string): [string, string] => {
    const at = id.indexOf('/');
    return [id.slice(0, at), id.slice(at + 1)];
};
