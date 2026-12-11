import { App } from 'obsidian';
import { Program } from './authoring/terms';
import { Source } from './authoring/source';
import { Lifetime } from './kernel/lifetime';
import { Cell, same } from './kernel/cell';
import { Scheduler } from './kernel/mount';
import { Lease, Resource, ResourceStore } from './kernel/resources';
import { activeNote, NoteContext, noteContext } from './adapters/obsidian/local';
import { noteProperty } from './adapters/obsidian/properties';
import { obsidianPackage } from './adapters/obsidian/capabilities';
import { ScriptHost } from './adapters/obsidian/script';
import { installStyles } from './adapters/obsidian/styles';
import { localMemory } from './adapters/obsidian/memory';
import { NoteProperty } from './view/evaluate';
import { Registry } from './view/registry';
import { ViewRenderer } from './view/renderer';
import { catalog } from './view/catalog';
import { standard } from './builtins';
import { installPackage, Package } from './package';

/** Where a block is hosted: in a note at its path, or in a sidebar that follows the active note and keeps the state its markup reads as `host.state`. */
export type Place = { kind: 'note'; path: string } | { kind: 'sidebar'; state: Cell<unknown> };

export class ComposedRuntime {
    readonly registry = new Registry();
    readonly store: ResourceStore;
    readonly scheduler = new Scheduler();
    readonly lifetime: Lifetime;
    private notes: Resource<{ path: string }, NoteContext>;
    private active: Resource<void, { path: string | null }>;
    private properties: Resource<NoteProperty, unknown>;
    constructor(app: App, owner: Lifetime, scripts: ScriptHost) {
        this.store = new ResourceStore({
            memory: localMemory(app),
            name: resource => this.registry.resources.idOf(resource),
        });
        this.lifetime = owner.child();
        this.notes = noteContext(app);
        this.active = activeNote(app);
        this.properties = noteProperty(app);
        this.lifetime.own(() => this.store.dispose());
        this.lifetime.own(this.installPackage(standard));
        this.lifetime.own(
            this.installPackage({ namespace: 'std', sources: [], resources: { catalog: catalog(this.registry) } }),
        );
        this.lifetime.own(this.installPackage(obsidianPackage(app, this.properties, scripts)));
    }
    /** One loader for every package source, shipped or vault: stylesheets and definition markup. */
    install(source: Source, namespace = 'vault'): () => void {
        if (!source.path.endsWith('.css')) return this.registry.install(source, namespace);
        const scope = this.lifetime.child();
        installStyles(source.text, scope);
        return () => scope.dispose();
    }
    /** A package's resources that name inputs ahead are filled for as long as it is installed. */
    installPackage(pkg: Package): () => void {
        const uninstall = installPackage(this.registry, pkg, (source, namespace) => this.install(source, namespace));
        const stops = Object.values(pkg.resources ?? {})
            .filter(resource => resource.ahead)
            .map(resource => this.store.fill(resource));
        return () => {
            stops.forEach(stop => stop());
            uninstall();
        };
    }
    mount(program: Program, el: HTMLElement, owner: Lifetime, place: Place): ViewRenderer {
        if (program.definitions.length)
            throw new Error('This source declares components; put definitions in the components folder');
        return new ViewRenderer(
            this.registry,
            this.store,
            this.scheduler,
            {
                properties: this.properties,
                context: element => ({
                    key: () => '',
                    equal: same,
                    open: (_input, sink, lifetime) => {
                        const note: Lease<{ path: string | null }> =
                            place.kind === 'note'
                                ? this.store.acquire(this.notes, { path: place.path })
                                : this.store.acquire(this.active, undefined);
                        const leases: Lease<unknown>[] =
                            place.kind === 'note' ? [note] : [note, this.store.acquire(place.state.read, undefined)];
                        const publish = () => {
                            const failed = leases.map(lease => lease.snapshot).find(state => state.status === 'failed');
                            if (failed?.status === 'failed') sink.fail(failed.error);
                            else if (
                                note.snapshot.status !== 'ready' ||
                                leases.some(lease => lease.snapshot.status === 'pending')
                            )
                                sink.pending();
                            else
                                sink.ready({
                                    path: note.snapshot.value.path,
                                    element,
                                    place: place.kind,
                                    ...(place.kind === 'sidebar' ? { state: place.state.handle() } : {}),
                                });
                        };
                        for (const lease of leases) {
                            lifetime.own(() => lease.release());
                            lifetime.own(lease.subscribe(publish));
                        }
                        publish();
                    },
                }),
            },
            el,
            owner,
            program.body,
            { vars: {}, imports: program.imports, namespace: 'vault' },
        );
    }
}
