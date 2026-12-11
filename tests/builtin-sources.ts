const { builtinSources } = require('../scripts/builtins.cjs');
export default builtinSources() as { path: string; text: string }[];
