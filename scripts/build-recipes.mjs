import esbuild from 'esbuild';
import { readdirSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const { packageSources } = createRequire(import.meta.url)('./builtins.cjs');

/**
 * Each recipes/<name>/ becomes one self-contained recipes/dist/<name>.js for a vault's components folder: a package whose index.ts default-exports
 * a Recipe, installed with the folder's .component and .css files as namespace <name>. npm dependencies are bundled in; `obsidian` resolves to the
 * module the folder loader passes each script.
 */
const runtimeApi = {
    name: 'runtime-api',
    setup(build) {
        build.onResolve({ filter: /^obsidian$/ }, args => ({ path: args.path, namespace: 'runtime-api' }));
        build.onLoad({ filter: /.*/, namespace: 'runtime-api' }, () => ({
            contents: 'module.exports = obsidian;',
            loader: 'js',
        }));
    },
};

const recipes = readdirSync('recipes', { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name !== 'dist')
    .map(e => e.name);
for (const name of recipes) {
    if (!existsSync(join('recipes', name, 'index.ts')) || !existsSync(join('recipes', name, `${name}.component`)))
        throw new Error(`recipes/${name} is not a package: it needs an index.ts and a ${name}.component`);
}

const install = name => `import recipe from './index.ts';
api.install({ ...recipe({ app }), namespace: ${JSON.stringify(name)}, sources: ${JSON.stringify(packageSources(join('recipes', name), name))} });`;

mkdirSync('recipes/dist', { recursive: true });
await Promise.all(
    recipes.map(name =>
        esbuild.build({
            stdin: {
                contents: install(name),
                resolveDir: join('recipes', name),
                sourcefile: `${name}.package.ts`,
                loader: 'ts',
            },
            outfile: join('recipes', 'dist', `${name}.js`),
            bundle: true,
            format: 'iife',
            target: 'es2018',
            plugins: [runtimeApi],
            banner: { js: `// ${name} recipe for the Components plugin. Copy into your vault's components folder.` },
            logLevel: 'warning',
        }),
    ),
);
console.log(`built ${recipes.length} recipes: ${recipes.join(', ')}`);
