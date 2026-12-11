import { compile } from '../src/markup/authoring/compile';
import { Source } from '../src/markup/authoring/source';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Scheduler } from '../src/markup/kernel/mount';
import { ResourceStore } from '../src/markup/kernel/resources';
import { EvaluationHost } from '../src/markup/view/evaluate';
import { Registry } from '../src/markup/view/registry';
import { ViewRenderer } from '../src/markup/view/renderer';
import { blockElement } from './dom';

export function mountBlock(
    runtime: { registry: Registry; store: ResourceStore; owner: Lifetime; properties: EvaluationHost['properties'] },
    source: Source,
    path = source.path,
    { el, doc } = blockElement(),
) {
    const renderer = new ViewRenderer(
        runtime.registry,
        runtime.store,
        new Scheduler(),
        {
            properties: runtime.properties,
            context: () => ({ key: () => '', open: (_input, sink) => sink.ready({ path, element: el }) }),
        },
        el,
        runtime.owner,
        compile(source).body,
        { vars: {}, imports: {}, namespace: 'vault' },
    );
    return { el, doc, renderer };
}
