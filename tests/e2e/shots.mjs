import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { active, cdp, js, quiet, screens, show, showingSidebar, stage, unstage, visiting } from './screens.mjs';

const RASTER_JITTER = 2;
const shotsDir =
    process.env.OBSIDIAN_E2E_OUTPUT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'out', 'shots');
const existing = process.argv.includes('--existing');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

async function selectedScreens() {
    if (!existing) return screens();
    const file = path.join(shotsDir, 'screens.json');
    if (fs.existsSync(file)) return json(file);
    const excluded = (process.env.OBSIDIAN_E2E_EXCLUDE ?? '').split('\n').filter(Boolean);
    if (!excluded.length) throw new Error('Set OBSIDIAN_E2E_EXCLUDE to excluded note names or paths before discovery');
    const selected = await js(async excluded => {
        const newest = new Map();
        for (const file of app.vault.getMarkdownFiles()) {
            const cache = app.metadataCache.getFileCache(file);
            const tags = cache?.frontmatter?.tags;
            if (
                [file.path, file.name, file.basename].some(name => excluded.includes(name)) ||
                [
                    ...(cache?.tags ?? []).map(t => t.tag),
                    ...(Array.isArray(tags) ? tags : tags == null ? [] : [tags]),
                ].some(t => String(t).replace(/^#/, '') === 'obj/personal')
            )
                continue;
            const blocks = [
                ...(await app.vault.cachedRead(file)).matchAll(/^```component[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm),
            ];
            if (!blocks.length) continue;
            const key = blocks.map(b => b[1].replace(/\r/g, '').trim()).join('\n---\n');
            const old = newest.get(key);
            if (
                !old ||
                file.stat.mtime > old.stat.mtime ||
                (file.stat.mtime === old.stat.mtime && file.path > old.path)
            )
                newest.set(key, file);
        }
        return [...newest.values()].sort((a, b) => a.path.localeCompare(b.path)).map(file => ({ path: file.path }));
    }, excluded);
    const heldAt = new Date().setHours(10, 9, 30, 0);
    const timed = selected.map(screen => ({ ...screen, heldAt }));
    save(file, timed);
    return timed;
}

async function startup(instant) {
    if (!Number.isFinite(instant)) throw new Error('Use a fresh output directory to freeze the capture time');
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(${instant => {
            const Real = Date;
            function Held(...args) {
                return new.target ? new Real(...(args.length ? args : [instant])) : new Real(instant).toString();
            }
            Object.setPrototypeOf(Held, Real);
            Held.prototype = Real.prototype;
            Held.now = () => instant;
            window.Date = Held;
            const waiting = setInterval(() => {
                if (!window.app?.vault) return;
                clearInterval(waiting);
                for (const name of ['getFiles', 'getMarkdownFiles']) {
                    const read = app.vault[name];
                    app.vault[name] = function (...args) {
                        return read
                            .apply(this, args)
                            .slice()
                            .sort((a, b) => a.path.localeCompare(b.path));
                    };
                }
            }, 0);
        }})(${instant})`,
    });
    await cdp.evaluate('location.reload()');
    await new Promise(resolve => setTimeout(resolve, 20000));
    return identifier;
}

const snapshots = scope =>
    js(
        (scope, selector) => {
            const encode = node =>
                node.nodeType === 1
                    ? {
                          tag: node.tagName,
                          attrs: Object.fromEntries([...node.attributes].map(a => [a.name, a.value])),
                          children: [...node.childNodes].filter(n => n.nodeType !== 8).map(encode),
                      }
                    : node.nodeValue;
            return [...document.querySelector(scope).querySelectorAll('.component')]
                .filter(el => !el.parentElement.closest('.component'))
                .map(el => {
                    const clone = el.cloneNode(true);
                    const comments = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
                    const remove = [];
                    while (comments.nextNode()) remove.push(comments.currentNode);
                    remove.forEach(node => node.remove());
                    const styleTable = [],
                        known = new Map();
                    return {
                        html: clone.outerHTML,
                        dom: encode(el),
                        styleTable,
                        styles: [el, ...el.querySelectorAll(selector)].map(node =>
                            ['', '::before', '::after'].map(pseudo => {
                                const style = getComputedStyle(node, pseudo || null);
                                const declaration = Object.fromEntries(
                                    [...style].map(name => [name, style.getPropertyValue(name)]),
                                );
                                const key = JSON.stringify(declaration);
                                if (!known.has(key)) {
                                    known.set(key, styleTable.length);
                                    styleTable.push(declaration);
                                }
                                return known.get(key);
                            }),
                        ),
                    };
                });
        },
        scope,
        process.env.OBSIDIAN_E2E_STYLE_SELECTOR ?? '*',
    );

const slug = s => s.replace(/\.md$/, '').replace(/[^\w.-]+/g, '_');

const rects = (scope, selector) =>
    js(
        (scope, selector) => {
            const within = document.querySelector(scope);
            const roots = [...within.querySelectorAll(selector)].filter(el => !el.parentElement.closest(selector));
            return roots.map(el => {
                const r = el.getBoundingClientRect();
                return { key: el.dataset.componentKey ?? null, x: r.x, y: r.y, width: r.width, height: r.height };
            });
        },
        scope,
        selector,
    );

const rewind = scope =>
    js(
        scope =>
            Promise.all(
                [...document.querySelectorAll(`${scope} video`)].map(
                    video =>
                        new Promise(resolve => {
                            video.pause();
                            if (video.currentTime === 0) return resolve();
                            video.addEventListener('seeked', resolve, { once: true });
                            video.currentTime = 0;
                        }),
                ),
            ),
        scope,
    );

async function shoot(rect, file) {
    if (rect.width < 1 || rect.height < 1) return false;
    const clip = {
        x: Math.floor(rect.x),
        y: Math.floor(rect.y),
        width: Math.ceil(rect.width),
        height: Math.ceil(rect.height),
        scale: 1,
    };
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return true;
}

async function captureScope(dir, name, scope, settled) {
    const shots = [];
    await rewind(scope);
    const blocks = existing ? await snapshots(scope) : [];
    const [whole] = await rects('body', scope);
    if (await shoot(whole, path.join(dir, `${name}.png`))) shots.push({ file: `${name}.png`, key: null });
    const roots = await rects(scope, '.component');
    for (const [i, root] of roots.entries()) {
        const file = `${name}.${i}.png`;
        if (blocks[i]) save(path.join(dir, `${file}.json`), blocks[i]);
        shots.push({
            file,
            key: root.key,
            width: Math.ceil(root.width),
            height: Math.ceil(root.height),
            drawn: await shoot(root, path.join(dir, file)),
            ...(blocks[i] ? { snapshot: `${file}.json` } : {}),
        });
    }
    return { name, settled, shots };
}

async function capture(...tags) {
    const captures = tags.map(tag => {
        if (!/^[\w-]+$/.test(tag)) throw new Error('Capture tags use letters, numbers, underscores and hyphens');
        const root = path.resolve(shotsDir),
            dir = path.resolve(root, tag);
        if (path.dirname(dir) !== root) throw new Error('Capture must stay inside its output directory');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        return { dir, manifest: [] };
    });
    const selected = await selectedScreens();
    const preload = existing ? await startup(selected[0]?.heldAt) : undefined;
    try {
        await stage();
        for (const screen of selected) {
            await visiting(screen, async file => {
                await show(file);
                for (const { dir, manifest } of captures)
                    manifest.push({
                        path: file,
                        ...(await captureScope(dir, slug(file), active, (await quiet(active)).settled)),
                    });
            });
            console.log(`Captured screen ${captures[0].manifest.length}`);
        }
        await showingSidebar(async scope => {
            for (const { dir, manifest } of captures)
                manifest.push({
                    path: null,
                    ...(await captureScope(dir, 'sidebar', scope, (await quiet(scope, 3000)).settled)),
                });
        });
        for (const { dir, manifest } of captures) {
            save(path.join(dir, 'manifest.json'), manifest);
            console.log(
                `${manifest.length} screens, ${manifest.reduce((n, s) => n + s.shots.length, 0)} shots -> ${dir}`,
            );
        }
    } finally {
        await unstage();
        if (preload) {
            await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: preload });
            await cdp.evaluate('location.reload()');
            await new Promise(resolve => setTimeout(resolve, 20000));
        }
    }
}

const differing = (a, b, ignored = []) =>
    js(
        async (a, b, jitter, ignored) => {
            const pixels = async b64 => {
                const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
                const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
                ctx.drawImage(bitmap, 0, 0);
                return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
            };
            const [p, q] = [await pixels(a), await pixels(b)];
            if (p.width !== q.width || p.height !== q.height) return { size: [p.width, p.height, q.width, q.height] };
            let count = 0,
                worst = 0;
            const box = { left: p.width, top: p.height, right: -1, bottom: -1 };
            const indices = [],
                mask = new Set(ignored);
            for (let i = 0; i < p.data.length; i += 4) {
                const delta = Math.max(
                    Math.abs(p.data[i] - q.data[i]),
                    Math.abs(p.data[i + 1] - q.data[i + 1]),
                    Math.abs(p.data[i + 2] - q.data[i + 2]),
                    Math.abs(p.data[i + 3] - q.data[i + 3]),
                );
                if (delta <= jitter || mask.has(i / 4)) continue;
                if (delta > worst) worst = delta;
                indices.push(i / 4);
                count++;
                const x = (i / 4) % p.width,
                    y = Math.floor(i / 4 / p.width);
                box.left = Math.min(box.left, x);
                box.right = Math.max(box.right, x);
                box.top = Math.min(box.top, y);
                box.bottom = Math.max(box.bottom, y);
            }
            return { count, worst, box, indices };
        },
        a,
        b,
        RASTER_JITTER,
        ignored,
    );

function changedPaths(a, b, at = '') {
    if (Object.is(a, b)) return [];
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
        return [at];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key =>
        changedPaths(a[key], b[key], `${at}/${key}`),
    );
}

async function diff(left, right, noiseTag, measuring = false) {
    const noise = noiseTag ? json(path.join(shotsDir, `${noiseTag}.json`)) : {};
    const measured = {};
    const load = tag =>
        new Map(
            JSON.parse(fs.readFileSync(path.join(shotsDir, tag, 'manifest.json'), 'utf8')).flatMap(s =>
                s.shots.map(shot => [shot.file, shot]),
            ),
        );
    const [a, b] = [load(left), load(right)];
    const rows = [];
    for (const file of new Set([...a.keys(), ...b.keys()])) {
        const shot = a.get(file) ?? b.get(file),
            label = shot.key ? `${file} (${shot.key})` : file;
        const snapshot = (shot, tag) => {
            if (!shot?.snapshot) return undefined;
            const result = json(path.join(shotsDir, tag, shot.snapshot));
            result.styles = result.styles.map(node => node.map(id => result.styleTable[id]));
            return result;
        };
        const before = snapshot(a.get(file), left),
            after = snapshot(b.get(file), right);
        const dom = changedPaths(before?.dom, after?.dom);
        const styles = changedPaths(before?.styles, after?.styles);
        const novel = (paths, known = []) => paths.filter(p => !known.some(k => p === k || p.startsWith(`${k}/`)));
        const details = {
            htmlEqual: before?.html === after?.html,
            htmlOrdering: before?.html !== after?.html && dom.length === 0,
            dom: novel(dom, noise[file]?.dom),
            styles: novel(styles, noise[file]?.styles),
        };
        measured[file] = { dom, styles, pixels: [], htmlOrdering: details.htmlOrdering };
        if (!a.has(file) || !b.has(file)) {
            rows.push({ file: label, verdict: a.has(file) ? `only in ${left}` : `only in ${right}` });
            continue;
        }
        if (a.get(file).drawn === false || b.get(file).drawn === false) {
            rows.push({
                file: label,
                verdict:
                    a.get(file).drawn !== b.get(file).drawn
                        ? 'drawn in one only'
                        : details.dom.length ||
                            details.styles.length ||
                            (details.htmlOrdering && !noise[file]?.htmlOrdering)
                          ? 'DOM or computed styles differ'
                          : 'same',
                ...details,
            });
            continue;
        }
        const [x, y] = [left, right].map(tag => fs.readFileSync(path.join(shotsDir, tag, file)));
        const d = x.equals(y)
            ? { count: 0, indices: [] }
            : await differing(x.toString('base64'), y.toString('base64'), noise[file]?.pixels);
        measured[file].pixels = d.indices ?? [];
        rows.push({
            file: label,
            verdict: d.size
                ? `size ${d.size[0]}x${d.size[1]} vs ${d.size[2]}x${d.size[3]}`
                : d.count
                  ? `${d.count} px by up to ${d.worst} in x ${d.box.left}-${d.box.right}, y ${d.box.top}-${d.box.bottom}`
                  : details.dom.length || details.styles.length || (details.htmlOrdering && !noise[file]?.htmlOrdering)
                    ? 'DOM or computed styles differ'
                    : 'same',
            ...details,
        });
    }
    const changed = rows.filter(r => r.verdict !== 'same');
    for (const r of changed) console.log(`${r.file}: ${r.verdict}`);
    console.log(`${rows.length - changed.length} same, ${changed.length} different`);
    save(path.join(shotsDir, `${left}-${right}.json`), rows);
    if (measuring) {
        save(path.join(shotsDir, `${left}-${right}-noise.json`), measured);
        console.log(
            `Noise measured: ${rows.filter(r => r.htmlEqual === false).length} HTML blocks; ${Object.values(measured).filter(r => r.styles.length).length} computed-style snapshots; ${Object.values(measured).filter(r => r.pixels.length).length} pixel masks`,
        );
    }
    process.exitCode = measuring ? 0 : changed.length ? 1 : 0;
}

const args = process.argv.slice(2).filter(arg => arg !== '--existing');
const noiseAt = args.indexOf('--noise');
const noiseTag = noiseAt < 0 ? undefined : args.splice(noiseAt, 2)[1];
const [command, ...tags] = args;
if (command === 'capture' && tags.length >= 1 && tags.length <= 2) await capture(...tags);
else if (['diff', 'noise'].includes(command) && tags.length === 2)
    await diff(tags[0], tags[1], noiseTag, command === 'noise');
else
    console.log(
        'usage: shots.mjs capture <tag> [--existing] | diff <tagA> <tagB> [--noise <name>] | noise <tagA> <tagB>',
    );
cdp.close();
