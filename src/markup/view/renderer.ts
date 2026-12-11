import { Cell } from '../kernel/cell';
import { Lifetime } from '../kernel/lifetime';
import { Mount, PassContext, Scheduler } from '../kernel/mount';
import { Resource, ResourceStore } from '../kernel/resources';
import { mountAt } from '../adapters/obsidian/host';
import { Evaluator, EvaluationHost, PreparedView } from './evaluate';
import { Term } from '../authoring/terms';
import { Environment } from './model';
import { Registry } from './registry';
import { Reconciler, ReconcileHooks } from './reconcile';

/** A block owns one reactive mount: its calls evaluate inline in the block's pass. */
export class ViewRenderer {
    private lifetime: Lifetime;
    readonly mount: Mount<PreparedView>;
    private evaluator: Evaluator;
    private reconciler: Reconciler;
    private actionError = new Cell('');
    constructor(
        registry: Registry,
        store: ResourceStore,
        scheduler: Scheduler,
        host: EvaluationHost,
        el: HTMLElement,
        owner: Lifetime,
        body: Term[],
        env: Environment,
    ) {
        const report = (error: unknown) => this.actionError.set(error instanceof Error ? error.message : String(error));
        this.lifetime = owner.child(report);
        this.evaluator = new Evaluator(registry, host.properties);
        const hooks: ReconcileHooks = {
            action: (closure, event) => {
                const scope = this.lifetime.child();
                const pass = actionPass(store, scope);
                this.actionError.set('');
                let acted = false;
                void this.evaluator
                    .action(closure, event, pass, () => {
                        acted = true;
                    })
                    .catch(report)
                    .finally(() => scope.dispose());
                return acted;
            },
        };
        this.reconciler = new Reconciler(el, this.lifetime, hooks);
        const context = host.context(el);
        this.mount = mountAt<PreparedView>(store, scheduler, el, {
            owner: this.lifetime,
            prepare: pass =>
                this.evaluator.prepare(evaluation => {
                    const scope = { ...env, vars: { ...env.vars, host: evaluation.read(context, undefined, pass) } };
                    const error = evaluation.read(this.actionError.read, undefined, pass);
                    const models = [
                        evaluation.boundary('root', body[0], scope, pass, () =>
                            evaluation.body(body, scope, pass, 'root'),
                        ),
                    ];
                    if (error)
                        models.push({
                            kind: 'element',
                            key: 'action-error',
                            tag: 'html:div',
                            props: { role: 'alert', class: 'component-error' },
                            styles: {},
                            children: [{ kind: 'text', key: 'message', text: error }],
                            actions: {},
                            prevent: [],
                            origin: body[0],
                        });
                    return models;
                }),
            commit: candidate => {
                this.reconciler.commit(candidate.models);
                for (const write of candidate.accept()) write.catch(report);
            },
            error: report,
        });
    }
}
/** Commands may read resources during their own owned operation, never a closed render pass. */
function actionPass(store: ResourceStore, lifetime: Lifetime): PassContext {
    const leases = new Map<Resource<any, any>, Map<string, any>>();
    const acquire = <I, T>(resource: Resource<I, T>, input: I) => {
        if (lifetime.disposed) throw new Error('Action is disposed');
        let keys = leases.get(resource);
        if (!keys) leases.set(resource, (keys = new Map()));
        const key = resource.key(input);
        let lease = keys.get(key);
        if (!lease) {
            lease = store.acquire(resource, input);
            keys.set(key, lease);
            lifetime.own(() => lease.release());
        }
        return lease;
    };
    return {
        lifetime,
        read: (r, i) => acquire(r, i).snapshot,
        ready: async (r, i) => {
            const state = acquire(r, i).snapshot;
            if (state.status === 'ready') return state.value;
            throw new Error('Action resource is not ready');
        },
    };
}
