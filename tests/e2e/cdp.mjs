import { pathToFileURL } from 'node:url';

const port = process.env.OBSIDIAN_E2E_PORT ?? '18343';
const vault = process.env.OBSIDIAN_E2E_VAULT;
if (!vault) throw new Error('Set OBSIDIAN_E2E_VAULT to the absolute path of the throwaway vault');

export async function connect() {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find(t => t.type === 'page' && t.url.includes('index.html'));
    if (!page) throw new Error(`No Obsidian renderer on port ${port}`);
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
    });
    let id = 0;
    const pending = new Map(),
        listeners = new Map();
    ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.method) listeners.get(m.method)?.(m.params);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
        }
    };
    const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const n = ++id;
            pending.set(n, { resolve, reject });
            ws.send(JSON.stringify({ id: n, method, params }));
        });
    const evaluate = async expression => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    const actual = await evaluate('app.vault.adapter.basePath');
    if (actual.replace(/[\\/]+$/, '').toLowerCase() !== vault.replace(/[\\/]+$/, '').toLowerCase()) {
        ws.close();
        throw new Error(`Refusing to drive ${actual}: expected ${vault}`);
    }
    /** Calls `listener` with each event of a method until the returned stop. */
    const on = (method, listener) => {
        listeners.set(method, listener);
        return () => listeners.delete(method);
    };
    return { send, evaluate, on, close: () => ws.close() };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const cdp = await connect();
    console.log(JSON.stringify(await cdp.evaluate(process.argv[2]), null, 2));
    cdp.close();
}
