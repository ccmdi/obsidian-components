import type { Recipe } from '../recipe';
import { summary } from './summary';
import { WorkoutRow } from './types';

const recipe: Recipe = () => ({
    functions: {
        summary: { parameters: ['rows', 'now'], invoke: ({ rows, now }) => summary(rows as WorkoutRow[], Number(now)) },
    },
});
export default recipe;
