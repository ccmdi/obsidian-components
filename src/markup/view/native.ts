import { compileExpression } from '../expression';
import { Arg, Definition } from '../authoring/terms';

/** Native widgets are registered definitions, parts to write markup with; the authoring grammar has no special adapter tags. */
export function nativeDefinition(id: string, args: Record<string, Arg>): Definition {
    const source = { path: id, text: '' },
        span = { start: 0, end: 0 };
    return {
        id,
        args,
        source,
        imports: {},
        part: true,
        body: [
            {
                kind: 'native',
                id: 0,
                driver: id,
                props: { kind: 'expression', code: compileExpression('args'), span },
                source,
                span,
            },
        ],
    };
}
