import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './cdp.mjs';

const VIEWPORT = { width: 1400, height: 3200, deviceScaleFactor: 1, mobile: false };

export const cdp = await connect();
export const js = (fn, ...args) => cdp.evaluate(`(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`);
export const active = '.workspace-leaf.mod-active .markdown-reading-view';

/** The notes of the vault to visit, each `{ path }`: one per distinct set of `component` blocks, the newest note holding it. */
const vaultScreens = () =>
    js(async () => {
        const fence = /^```component[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
        const newest = new Map();
        for (const file of app.vault.getMarkdownFiles()) {
            const blocks = [...(await app.vault.cachedRead(file)).matchAll(fence)];
            if (!blocks.length) continue;
            const signature = blocks.map(b => b[1].replace(/\r/g, '').trim()).join('\n---\n');
            const seen = newest.get(signature);
            if (
                !seen ||
                file.stat.mtime > seen.stat.mtime ||
                (file.stat.mtime === seen.stat.mtime && file.path > seen.path)
            )
                newest.set(signature, file);
        }
        return [...newest.values()].sort((a, b) => a.path.localeCompare(b.path)).map(note => ({ path: note.path }));
    });

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
/** The vault folder fixtures are copied into for a visit. */
const fixtureFolder = 'E2E fixtures';
const filesUnder = dir =>
    fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap(entry =>
            entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
        );
const inVault = file => `${fixtureFolder}/${path.relative(fixtures, file).split(path.sep).join('/')}`;

/**
 * The notes kept under fixtures/ for components the vault does not use: each note at its top is a screen, created for its visit with every file
 * in its subfolders beside it, those in name order a minute apart in modification time. A screen whose note names `e2e-held-at` is seen at that instant.
 * One with a `<note>.lanyard.json` and `<note>.lanyard.png` beside it is seen with Lanyard and Discord played by `fakeDiscord`.
 */
function fixtureScreens() {
    const all = filesUnder(fixtures).sort(),
        base = Date.UTC(2026, 0, 1);
    const companions = all
        .filter(file => path.dirname(file) !== fixtures)
        .map((file, at) => ({
            path: inVault(file),
            data: fs.readFileSync(file).toString('base64'),
            mtime: base + at * 60000,
        }));
    return all
        .filter(file => path.dirname(file) === fixtures && file.endsWith('.md'))
        .map(file => {
            const text = fs.readFileSync(file, 'utf8').replace(/\r/g, ''),
                held = /^e2e-held-at: (.+)$/m.exec(text)?.[1],
                lanyard = file.replace(/\.md$/, '.lanyard');
            return {
                path: inVault(file),
                text,
                companions,
                ...(held ? { heldAt: new Date(held).getTime() } : {}),
                ...(fs.existsSync(`${lanyard}.json`)
                    ? {
                          discord: {
                              ...JSON.parse(fs.readFileSync(`${lanyard}.json`, 'utf8')),
                              image: fs.readFileSync(`${lanyard}.png`).toString('base64'),
                          },
                      }
                    : {}),
            };
        });
}

/** Every screen: the vault's own, then the fixtures. */
export const screens = async () => [...(await vaultScreens()), ...fixtureScreens()];

const responses = path.join(path.dirname(fileURLToPath(import.meta.url)), 'responses');
/** The invented answer to each URL the files under responses/ name: a string as the text of the response, anything else as its JSON. */
const answers = () =>
    Object.assign(
        {},
        ...fs
            .readdirSync(responses)
            .filter(file => file.endsWith('.json'))
            .sort()
            .map(file => JSON.parse(fs.readFileSync(path.join(responses, file), 'utf8'))),
    );

/**
 * Runs `run` with every URL under responses/ answered from there with status 200, whether asked through `fetch` or through the message
 * Obsidian's `requestUrl` sends. Any other request goes out as it is.
 */
async function faking(run) {
    await js(answers => {
        const ipc = window.electron.ipcRenderer,
            real = (window.__realNetwork = { fetch: window.fetch, send: ipc.send });
        const body = url =>
            Object.prototype.hasOwnProperty.call(answers, url)
                ? new TextEncoder().encode(
                      typeof answers[url] === 'string' ? answers[url] : JSON.stringify(answers[url]),
                  ).buffer
                : undefined;
        window.fetch = function (input, ...rest) {
            const bytes = body(String(input?.url ?? input));
            return bytes
                ? Promise.resolve(new Response(bytes, { status: 200 }))
                : real.fetch.call(this, input, ...rest);
        };
        ipc.send = function (channel, id, request, ...rest) {
            const bytes = channel === 'request-url' ? body(request?.url) : undefined;
            if (!bytes) return real.send.call(this, channel, id, request, ...rest);
            setTimeout(() => ipc.emit(id, {}, { status: 200, headers: {}, body: bytes }));
        };
    }, answers());
    try {
        return await run();
    } finally {
        await js(() => {
            const { fetch, send } = window.__realNetwork;
            window.fetch = fetch;
            window.electron.ipcRenderer.send = send;
            delete window.__realNetwork;
        });
    }
}

/** The instant every visit is seen at unless its screen names one: today at 10:09:30 here, so two captures of one day show the same time. */
const today = new Date(),
    heldAt = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 9, 30).getTime();

/** Holds the page's clock at an instant: `Date.now()` and a `new Date()` without arguments read it until `release`; timers run on. */
const hold = instant =>
    js(instant => {
        const Real = (window.__realDate ??= Date);
        function Held(...args) {
            return new.target ? new Real(...(args.length ? args : [instant])) : new Real(instant).toString();
        }
        Object.setPrototypeOf(Held, Real);
        Held.prototype = Real.prototype;
        Held.now = () => instant;
        window.Date = Held;
    }, instant);
const release = () =>
    js(() => {
        if (window.__realDate) {
            window.Date = window.__realDate;
            delete window.__realDate;
        }
    });

/**
 * Plays Lanyard and Discord for a visit: a socket to Lanyard says hello and answers a subscription to a user `presences` names with that presence;
 * an application's icon is answered from `icons`, to `fetch` and `requestUrl` alike, and Discord's image hosts answer with `image`. Returns the undo.
 */
async function fakeDiscord({ presences, icons, image }) {
    await js(
        (presences, icons) => {
            const ipc = window.electron.ipcRenderer;
            const own = {
                WebSocket: window.WebSocket,
                fetch: window.fetch,
                send: Object.prototype.hasOwnProperty.call(ipc, 'send') ? ipc.send : undefined,
            };
            const later = run => setTimeout(run, 0);
            class Lanyard {
                constructor(url) {
                    if (url !== 'wss://api.lanyard.rest/socket') return new own.WebSocket(url);
                    this.readyState = 0;
                    later(() => {
                        this.readyState = 1;
                        this.onopen?.({});
                        this.message({ op: 1, d: { heartbeat_interval: 30000 } });
                    });
                }
                send(text) {
                    const { op, d } = JSON.parse(text);
                    if (op === 2 && d.subscribe_to_id in presences)
                        later(() => this.message({ op: 0, t: 'INIT_STATE', d: presences[d.subscribe_to_id] }));
                }
                close() {
                    if (this.readyState === 3) return;
                    this.readyState = 3;
                    later(() => this.onclose?.({ code: 1005, reason: '' }));
                }
                message(data) {
                    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(data) });
                }
            }
            for (const [at, name] of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].entries())
                Lanyard[name] = Lanyard.prototype[name] = at;
            const icon = url => {
                const id = /^https:\/\/discord\.com\/api\/v10\/applications\/(\d+)\/rpc$/.exec(url)?.[1];
                return (
                    id &&
                    (id in icons
                        ? { status: 200, body: JSON.stringify({ id, icon: icons[id] }) }
                        : { status: 404, body: JSON.stringify({ message: 'Unknown Application', code: 10002 }) })
                );
            };
            window.WebSocket = Lanyard;
            window.fetch = function (input, init) {
                const answer = icon(String(input?.url ?? input));
                return answer
                    ? Promise.resolve(
                          new Response(answer.body, {
                              status: answer.status,
                              headers: { 'Content-Type': 'application/json' },
                          }),
                      )
                    : own.fetch.call(this, input, init);
            };
            // requestUrl answers over this channel from Obsidian's main process, where no page can reach it.
            ipc.send = function (channel, reply, request, ...rest) {
                const answer = channel === 'request-url' && icon(request.url);
                if (!answer)
                    return (own.send ?? Object.getPrototypeOf(ipc).send).call(this, channel, reply, request, ...rest);
                later(() =>
                    ipc.emit(
                        reply,
                        {},
                        {
                            status: answer.status,
                            headers: { 'content-type': 'application/json' },
                            body: new TextEncoder().encode(answer.body).buffer,
                        },
                    ),
                );
            };
            window.__discordFaked = own;
        },
        presences,
        icons,
    );
    const images = cdp.on('Fetch.requestPaused', ({ requestId }) =>
        cdp.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
            body: image,
        }),
    );
    await cdp.send('Fetch.enable', {
        patterns: ['https://cdn.discordapp.com/*', 'https://i.scdn.co/*', 'https://media.discordapp.net/*'].map(
            urlPattern => ({ urlPattern }),
        ),
    });
    return async () => {
        await cdp.send('Fetch.disable');
        images();
        await js(() => {
            const own = window.__discordFaked,
                ipc = window.electron.ipcRenderer;
            window.WebSocket = own.WebSocket;
            window.fetch = own.fetch;
            if (own.send) ipc.send = own.send;
            else delete ipc.send;
            delete window.__discordFaked;
        });
    };
}

/** Creates a file and any folder above it that is missing, in order, pushing each path to `made` once it exists. */
async function create(file, made) {
    const parts = file.path.split('/');
    for (let at = 1; at < parts.length; at++) {
        const folder = parts.slice(0, at).join('/');
        if (
            await js(
                async folder => !app.vault.getAbstractFileByPath(folder) && !!(await app.vault.createFolder(folder)),
                folder,
            )
        )
            made.push(folder);
    }
    await js(async file => {
        if (app.vault.getAbstractFileByPath(file.path)) throw new Error(`${file.path} already exists`);
        const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0)),
            stat = file.mtime ? { ctime: file.mtime, mtime: file.mtime } : undefined;
        const note = file.path.endsWith('.md')
            ? await app.vault.create(file.path, new TextDecoder().decode(bytes), stat)
            : await app.vault.createBinary(file.path, bytes.buffer, stat);
        if (note.extension === 'md')
            while (!app.metadataCache.getFileCache(note)) await new Promise(resolve => setTimeout(resolve, 50));
    }, file);
    made.push(file.path);
}

/** Visits a screen by its path with the page's clock held; one with `text` is created first, with its companions and any folder they need, and all of it deleted afterwards. */
export async function visiting(screen, visit) {
    const seen = async () => {
        await hold(screen.heldAt ?? heldAt);
        try {
            return await faking(async () => {
                const unfake = screen.discord && (await fakeDiscord(screen.discord));
                try {
                    return await visit(screen.path);
                } finally {
                    if (unfake) await unfake();
                }
            });
        } finally {
            await release();
        }
    };
    if (screen.text === undefined) return seen();
    const made = [];
    try {
        for (const file of [
            ...(screen.companions ?? []),
            { path: screen.path, data: Buffer.from(screen.text).toString('base64') },
        ])
            await create(file, made);
        if (
            (await js(async path => await app.vault.read(app.vault.getAbstractFileByPath(path)), screen.path)) !==
            screen.text
        )
            throw new Error(`Something rewrote ${screen.path} as it was created`);
        return await seen();
    } finally {
        await js(async made => {
            for (const path of made.reverse()) {
                const entry = app.vault.getAbstractFileByPath(path);
                if (entry) await app.vault.delete(entry, true);
            }
        }, made);
    }
}

export const show = file =>
    js(async file => {
        const leaf = window.__shotLeaf?.parent ? window.__shotLeaf : (window.__shotLeaf = app.workspace.getLeaf('tab'));
        await leaf.setViewState({ type: 'markdown', active: true, state: { file, mode: 'preview' } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
    }, file);

/** Runs `visit` with the sidebar holding a component revealed and the network answered as `faking` answers it, given the scope to capture. Nothing runs when the workspace has no such sidebar. */
export async function showingSidebar(visit) {
    const scope = await js(async () => {
        const leaf = app.workspace.getLeavesOfType('component-markup-sidebar')[0];
        if (!leaf) return null;
        await app.workspace.revealLeaf(leaf);
        return '.workspace-leaf-content[data-type="component-markup-sidebar"]';
    });
    if (scope) await faking(() => visit(scope));
}

/** Starts recording the layout shifts that move something within a scope, input-driven ones included, each with the blocks or elements it moved there. */
export const watchShifts = scope =>
    js(scope => {
        const label = node => {
            const el = node?.nodeType === 1 ? node : node?.parentElement;
            const block = el?.closest('[data-component-key], [class*="block-language-"]');
            return block
                ? (block.dataset.componentKey ??
                      [...block.classList].find(c => c.startsWith('block-language-')).slice(15))
                : (el?.localName ?? '?');
        };
        window.__shifts?.observer.disconnect();
        const shifts = (window.__shifts = {
            entries: [],
            record: list => {
                for (const e of list) {
                    const within = e.sources.filter(
                        s =>
                            s.node?.isConnected &&
                            (s.node.nodeType === 1 ? s.node : s.node.parentElement).closest(scope),
                    );
                    if (within.length)
                        shifts.entries.push({ at: e.startTime, value: e.value, moved: within.map(s => label(s.node)) });
                }
            },
        });
        shifts.observer = new PerformanceObserver(list => shifts.record(list.getEntries()));
        shifts.observer.observe({ type: 'layout-shift' });
    }, scope);

/** The summed score of the shifts recorded since a page time, and how often each block or element moved; recording stops. */
export const shifts = (since = 0) =>
    js(since => {
        const { observer, record } = window.__shifts;
        record(observer.takeRecords());
        observer.disconnect();
        const entries = window.__shifts.entries.filter(e => e.at >= since);
        const moved = {};
        for (const entry of entries) for (const label of entry.moved) moved[label] = (moved[label] ?? 0) + 1;
        return { score: entries.reduce((sum, e) => sum + e.value, 0), moved };
    }, since);

/** A shift score with its first two significant digits, so a small shift does not read as none. */
export const scoreText = score => (score ? score.toPrecision(2) : '0');

/** What moved, most often first. */
export const movedText = moved =>
    Object.entries(moved)
        .sort((a, b) => b[1] - a[1])
        .map(([label, count]) => `${label}x${count}`)
        .join(' ');

/** Waits until nothing in a scope has changed for `quietMs`: its DOM, its images loading and what its canvases show. */
export const quiet = (selector, quietMs = 1200, maxMs = 20000) =>
    js(
        (selector, quietMs, maxMs) =>
            new Promise(resolve => {
                const el = document.querySelector(selector);
                const started = performance.now();
                let last = started,
                    drawn = '';
                const observer = new MutationObserver(() => {
                    last = performance.now();
                });
                observer.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
                const tick = () => {
                    const now = performance.now(),
                        drawing = [...el.querySelectorAll('canvas')].map(canvas => canvas.toDataURL()).join();
                    if (drawing !== drawn) {
                        drawn = drawing;
                        last = now;
                    }
                    const loading = [...el.querySelectorAll('img')].some(i => !i.complete);
                    if ((now - last >= quietMs && !loading) || now - started >= maxMs) {
                        observer.disconnect();
                        resolve({ settled: now - started < maxMs, lastMs: last - started });
                    } else setTimeout(tick, 100);
                };
                tick();
            }),
        selector,
        quietMs,
        maxMs,
    );

const still = on =>
    js(on => {
        document.getElementById('shots-still')?.remove();
        if (on)
            document.head.createEl('style', {
                attr: { id: 'shots-still' },
                text: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }',
            });
    }, on);

export async function stage(height = VIEWPORT.height) {
    await js(() => {
        const win = require('@electron/remote').getCurrentWindow();
        win.webContents.setBackgroundThrottling(false);
        win.show();
    });
    if (await js(() => !!document.querySelector('.modal-container')))
        throw new Error('A modal is open over the workspace; close it before capturing');
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, height });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    await still(true);
}

export async function unstage() {
    await still(false);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
}
