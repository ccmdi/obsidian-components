import type { Recipe } from '../recipe';
import { completions } from './completions';

const recipe: Recipe = ({ app }) => ({ resources: { completions: completions(app) } });
export default recipe;
