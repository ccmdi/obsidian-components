import { Source } from './authoring/source';
import { Resource } from './kernel/resources';
import { PureFunction } from './pure';
import { LayerDriver, NodeDriver } from './view/model';
import { nativeDefinition } from './view/native';
import { Command, Registry } from './view/registry';

/** A package's JS capabilities, named within its namespace; each element is called like a component, and each schema is an Arg type. */
export interface Capabilities {
    functions?: Record<string, PureFunction>;
    resources?: Record<string, Resource<any, any>>;
    commands?: Record<string, Command>;
    elements?: Record<string, NodeDriver | LayerDriver>;
    schemas?: Record<string, (value: unknown) => boolean>;
}
/** One droppable unit: capabilities, then markup and stylesheets, all under one namespace. */
export interface Package extends Capabilities {
    namespace: string;
    sources: Source[];
}

export function installPackage(
    registry: Registry,
    pkg: Package,
    install: (source: Source, namespace: string) => () => void,
): () => void {
    const named = <T>(entries: Record<string, T> = {}) =>
        Object.fromEntries(Object.entries(entries).map(([name, value]) => [`${pkg.namespace}/${name}`, value]));
    const elements = named(pkg.elements);
    const offs = [
        registry.functions.install(named(pkg.functions)),
        registry.resources.install(named(pkg.resources)),
        registry.commands.install(named(pkg.commands)),
        registry.schemas.install(named(pkg.schemas)),
        registry.elements.install(elements),
        ...Object.entries(elements).map(([id, driver]) => registry.register(nativeDefinition(id, driver.args))),
        ...pkg.sources.map(source => install(source, pkg.namespace)),
    ];
    return () => offs.reverse().forEach(off => off());
}
