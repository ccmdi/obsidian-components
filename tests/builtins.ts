import { standard } from '../src/markup/builtins';
import { installPackage } from '../src/markup/package';
import { Registry } from '../src/markup/view/registry';

export const builtins = (registry: Registry) =>
    installPackage(registry, standard, (source, namespace) =>
        source.path.endsWith('.css') ? () => {} : registry.install(source, namespace),
    );
