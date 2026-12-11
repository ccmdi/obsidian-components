const { readdirSync, readFileSync } = require('fs');

const roots = ['src/markup/compositions'];
/** A folder's markup and stylesheets, in the shape the vault loader reads its folder. */
const packageSources = (root, prefix) =>
    readdirSync(root)
        .filter(file => /\.(component|css)$/.test(file))
        .sort()
        .map(file => ({ path: `${prefix}/${file}`, text: readFileSync(`${root}/${file}`, 'utf8') }));
const builtinSources = () => roots.flatMap(root => packageSources(root, root.slice(4)));

const builtinSourcesPlugin = {
    name: 'builtin-sources',
    setup(build) {
        build.onResolve({ filter: /^builtin-sources$/ }, () => ({
            path: 'builtin-sources',
            namespace: 'builtin-sources',
        }));
        build.onLoad({ filter: /.*/, namespace: 'builtin-sources' }, () => ({
            contents: `export default ${JSON.stringify(builtinSources())};`,
            loader: 'js',
            watchDirs: roots,
        }));
    },
};
module.exports = { builtinSources, builtinSourcesPlugin, packageSources };
