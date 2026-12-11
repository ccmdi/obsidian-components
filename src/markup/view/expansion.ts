import type { Closure, Environment } from './model';

/** Lexical definition expansion and dynamic closure invocation are different recursion paths. */
export interface Expansion {
    definitions: readonly string[];
    closures: readonly Closure[];
}
export const emptyExpansion: Expansion = { definitions: [], closures: [] };
export function enterDefinition(scope: Expansion, id: string): Expansion {
    if (scope.definitions.includes(id)) throw new Error(`Definition cycle: ${[...scope.definitions, id].join(' → ')}`);
    return { definitions: [...scope.definitions, id], closures: scope.closures };
}
export function invokeClosure(environment: Environment, closure: Closure): Expansion {
    const dynamic = environment.expansion ?? emptyExpansion;
    if (dynamic.closures.includes(closure)) throw new Error('Closure invocation cycle');
    return { definitions: closure.env.expansion?.definitions ?? [], closures: [...dynamic.closures, closure] };
}
