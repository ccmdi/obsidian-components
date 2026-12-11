import type { Span } from './authoring/source';
import { pureFunctions, positional, number as toNumber, equal, filled } from './pure';

/** The brace expression language: literals, lexical references, operators, `if` and pure function calls. */
export type ExpressionToken = (
    | { type: 'number'; value: number }
    | { type: 'string'; value: string }
    | { type: 'name'; value: string }
    | { type: 'op'; value: string }
) & { span: Span };

const operators = ['==', '!=', '>=', '<=', '&&', '||', '??', '>', '<', '!', '+', '-', '*', '/', '(', ')', ','];

/** Tokens come one at a time, so a reader keeps those before a refusal. */
export function* tokenizeExpression(input: string): Generator<ExpressionToken> {
    let i = 0;
    while (i < input.length) {
        const c = input[i],
            start = i;
        if (/\s/.test(c)) {
            i++;
            continue;
        }
        if (c === '"' || c === "'") {
            let value = '';
            i++;
            while (i < input.length && input[i] !== c) {
                if (input[i] === '\\' && i + 1 < input.length) {
                    const e = input[++i];
                    value += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
                } else value += input[i];
                i++;
            }
            i = Math.min(i + 1, input.length);
            yield { type: 'string', value, span: { start, end: i } };
            continue;
        }
        const number = /^(\d+\.?\d*|\.\d+)/.exec(input.slice(i));
        if (number) {
            i += number[0].length;
            yield { type: 'number', value: parseFloat(number[0]), span: { start, end: i } };
            continue;
        }
        const name = /^[A-Za-z_][\w.:]*/.exec(input.slice(i));
        if (name) {
            i += name[0].length;
            yield { type: 'name', value: name[0], span: { start, end: i } };
            continue;
        }
        const op = operators.find(o => input.startsWith(o, i));
        if (!op) throw new Error(`Unexpected character: ${c} at position ${i}`);
        i += op.length;
        yield { type: 'op', value: op, span: { start, end: i } };
    }
}

type Expr =
    | { type: 'reference'; path: string }
    | { type: 'literal'; value: unknown }
    | { type: 'unary'; operator: string; operand: Expr }
    | { type: 'binary'; operator: string; left: Expr; right: Expr }
    | { type: 'if'; condition: Expr; then: Expr; else: Expr }
    | { type: 'call'; name: string; args: Expr[] };

/** Precedence climbing, loosest first; each level is left-associative. */
const levels = [['||', '??'], ['&&'], ['==', '!='], ['>', '>=', '<', '<='], ['+', '-'], ['*', '/']];

function parse(tokens: ExpressionToken[]): Expr {
    let at = 0;
    const peek = () => tokens[at];
    const isOp = (value: string) => peek()?.type === 'op' && peek().value === value;
    const expect = (value: string) => {
        if (!isOp(value)) throw new Error(`Expected '${value}'`);
        at++;
    };
    const binary = (level: number): Expr => {
        if (level === levels.length) return unary();
        let left = binary(level + 1);
        while (peek()?.type === 'op' && levels[level].includes(peek().value as string)) {
            const operator = tokens[at++].value as string;
            left = { type: 'binary', operator, left, right: binary(level + 1) };
        }
        return left;
    };
    const unary = (): Expr =>
        isOp('!') || isOp('-')
            ? { type: 'unary', operator: tokens[at++].value as string, operand: unary() }
            : primary();
    const primary = (): Expr => {
        const token = tokens[at++];
        if (!token) throw new Error('Unexpected end of expression');
        if (token.type === 'number' || token.type === 'string') return { type: 'literal', value: token.value };
        if (token.type === 'op') {
            if (token.value !== '(') throw new Error(`Unexpected token: ${token.value}`);
            const inner = binary(0);
            expect(')');
            return inner;
        }
        if (token.value === 'true' || token.value === 'false')
            return { type: 'literal', value: token.value === 'true' };
        if (!isOp('(')) return { type: 'reference', path: token.value };
        at++;
        const args: Expr[] = [];
        if (!isOp(')'))
            do args.push(binary(0));
            while (isOp(',') && ++at);
        expect(')');
        if (token.value !== 'if') return { type: 'call', name: token.value, args };
        if (args.length === 1)
            return {
                type: 'if',
                condition: args[0],
                then: { type: 'literal', value: true },
                else: { type: 'literal', value: false },
            };
        return { type: 'if', condition: args[0], then: args[1], else: args[2] ?? { type: 'literal', value: false } };
    };
    const expr = binary(0);
    if (at < tokens.length) throw new Error(`Unexpected token after expression: ${String(tokens[at].value)}`);
    return expr;
}

type Scope = { lookup: (path: string) => unknown; call: (name: string, args: unknown[]) => unknown };
function evaluate(expr: Expr, scope: Scope): unknown {
    switch (expr.type) {
        case 'reference':
            return scope.lookup(expr.path);
        case 'literal':
            return expr.value;
        case 'unary': {
            const value = evaluate(expr.operand, scope);
            return expr.operator === '!' ? !isTruthy(value) : -toNumber(value);
        }
        case 'if':
            return evaluate(isTruthy(evaluate(expr.condition, scope)) ? expr.then : expr.else, scope);
        case 'call':
            return scope.call(
                expr.name,
                expr.args.map(a => evaluate(a, scope)),
            );
        case 'binary': {
            const left = evaluate(expr.left, scope);
            if (expr.operator === '&&') return isTruthy(left) ? evaluate(expr.right, scope) : left;
            if (expr.operator === '||') return isTruthy(left) ? left : evaluate(expr.right, scope);
            if (expr.operator === '??') return left ?? evaluate(expr.right, scope);
            const right = evaluate(expr.right, scope);
            switch (expr.operator) {
                case '==':
                    return equal(left, right);
                case '!=':
                    return !equal(left, right);
                case '>':
                    return toNumber(left) > toNumber(right);
                case '>=':
                    return toNumber(left) >= toNumber(right);
                case '<':
                    return toNumber(left) < toNumber(right);
                case '<=':
                    return toNumber(left) <= toNumber(right);
                case '+':
                    return typeof left === 'string' || typeof right === 'string'
                        ? String(left ?? '') + String(right ?? '')
                        : toNumber(left) + toNumber(right);
                case '-':
                    return toNumber(left) - toNumber(right);
                case '*':
                    return toNumber(left) * toNumber(right);
                case '/':
                    return toNumber(left) / toNumber(right);
            }
            throw new Error(`Unknown operator ${expr.operator}`);
        }
    }
}

/** What an expression names: every path it looks up and every function it calls, with how many arguments, on any branch. */
export interface Usage {
    references: string[];
    calls: { name: string; arity: number }[];
}
function usage(expr: Expr, into: Usage = { references: [], calls: [] }): Usage {
    if (expr.type === 'reference') into.references.push(expr.path);
    else if (expr.type === 'unary') usage(expr.operand, into);
    else if (expr.type === 'binary') {
        usage(expr.left, into);
        usage(expr.right, into);
    } else if (expr.type === 'if') [expr.condition, expr.then, expr.else].forEach(part => usage(part, into));
    else if (expr.type === 'call') {
        into.calls.push({ name: expr.name, arity: expr.args.length });
        expr.args.forEach(arg => usage(arg, into));
    }
    return into;
}

export interface Compiled {
    usage: Usage;
    evaluate(lookup: (path: string) => unknown, call?: (name: string, args: unknown[]) => unknown): unknown;
}
export function compileExpression(input: string): Compiled {
    const ast = parse([...tokenizeExpression(input)]);
    return {
        usage: usage(ast),
        evaluate: (
            lookup,
            call = (name, args) => {
                const fn = pureFunctions[name];
                if (!fn) throw new Error(`Unknown pure function ${name}`);
                return positional(fn, args);
            },
        ) => evaluate(ast, { lookup, call }),
    };
}

/** Quoted text with brace parts: one blank part makes the whole value null, so a line built from missing data disappears. */
export function compileInterpolation(parts: (string | Compiled)[]): Compiled {
    const compiled = parts.filter((part): part is Compiled => typeof part !== 'string');
    return {
        usage: {
            references: compiled.flatMap(part => part.usage.references),
            calls: compiled.flatMap(part => part.usage.calls),
        },
        evaluate: (lookup, call) => {
            let text = '';
            for (const part of parts) {
                const value = typeof part === 'string' ? part : filled(part.evaluate(lookup, call));
                if (value === null) return null;
                text += value;
            }
            return text;
        },
    };
}

/** Falsy: undefined, null, false, 0, "", and the strings "undefined", "null", "false" and "0". */
export function isTruthy(value: unknown): boolean {
    if (value === undefined || value === null || value === false || value === 0 || value === '') return false;
    return typeof value !== 'string' || !['undefined', 'null', 'false', '0'].includes(value.toLowerCase());
}
