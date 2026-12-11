import {
    active,
    cdp,
    js,
    movedText,
    scoreText,
    quiet,
    screens,
    shifts,
    stage,
    unstage,
    visiting,
    watchShifts,
} from './screens.mjs';

const blank = () => js(() => window.__shotLeaf?.setViewState({ type: 'empty' }));

/** A note opened from an empty tab as a user opens one, in reading view. */
const navigate = file =>
    js(async file => {
        const leaf = window.__shotLeaf?.parent ? window.__shotLeaf : (window.__shotLeaf = app.workspace.getLeaf('tab'));
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await leaf.openFile(app.vault.getAbstractFileByPath(file), { active: true, state: { mode: 'preview' } });
    }, file);

/** The shifts of a second visit, from the navigation until the note is quiet; the first visit leaves what a visit keeps. */
async function visit(file) {
    await blank();
    await navigate(file);
    await quiet(active);
    await blank();
    await watchShifts(active);
    await navigate(file);
    const { settled } = await quiet(active);
    return { ...(await shifts()), settled };
}

/** A copy of a note beside it without some properties. Delete it with `drop`. */
const copy = (file, without) =>
    js(
        async (file, without) => {
            const note = app.vault.getAbstractFileByPath(file),
                body = await app.vault.read(note);
            const path = `${note.parent.isRoot() ? '' : note.parent.path + '/'}${note.basename} first visit.md`;
            const created = await app.vault.create(path, body);
            const indexed = () => {
                const fm = app.metadataCache.getFileCache(created)?.frontmatter ?? {};
                return app.metadataCache.getFileCache(created) && without.every(key => !(key in fm));
            };
            if (without.length)
                await app.fileManager.processFrontMatter(created, fm => {
                    for (const key of without) delete fm[key];
                });
            while (!indexed()) await new Promise(resolve => setTimeout(resolve, 50));
            if (!without.length && (await app.vault.read(created)) !== body)
                throw new Error(`Something rewrote ${path} as it was created`);
            return path;
        },
        file,
        without,
    );

const drop = path =>
    js(async path => {
        const note = app.vault.getAbstractFileByPath(path);
        if (note) await app.vault.delete(note);
    }, path);

/** The properties of the host note that a first render of a copy writes, the copy stripped of every property. */
async function written(file) {
    const probe = await js(async file => {
        const note = app.vault.getAbstractFileByPath(file);
        const path = `${note.parent.isRoot() ? '' : note.parent.path + '/'}${note.basename} probe.md`;
        const created = await app.vault.create(path, await app.vault.read(note));
        await app.fileManager.processFrontMatter(created, fm => {
            for (const key of Object.keys(fm)) delete fm[key];
        });
        const manager = app.fileManager,
            original = manager.processFrontMatter,
            keys = (window.__written = new Set());
        manager.processFrontMatter = function (target, edit, ...rest) {
            if (target !== created || !new Error().stack.includes('plugin:components'))
                return original.call(this, target, edit, ...rest);
            return original.call(
                this,
                target,
                fm => {
                    const before = new Set(Object.keys(fm));
                    edit(fm);
                    for (const key of Object.keys(fm)) if (!before.has(key)) keys.add(key);
                },
                ...rest,
            );
        };
        window.__restoreWritten = () => {
            manager.processFrontMatter = original;
        };
        return path;
    }, file);
    try {
        await blank();
        await navigate(probe);
        await quiet(active);
        return await js(() => [...window.__written]);
    } finally {
        await js(() => window.__restoreWritten());
        await blank();
        await drop(probe);
    }
}

/** The shifts of the first visit to a copy, from the navigation until the note is quiet; the copy is deleted after. */
async function firstVisit(file, without) {
    const path = await copy(file, without);
    try {
        await blank();
        await watchShifts(active);
        await navigate(path);
        const { settled } = await quiet(active);
        return { ...(await shifts()), settled };
    } finally {
        await blank();
        await drop(path);
    }
}

await stage();
const rows = [];
for (const screen of await screens())
    await visiting(screen, async file => {
        const second = await visit(file),
            keys = await written(file);
        rows.push({ file, second, keys, first: await firstVisit(file, keys) });
    });
await blank();
await unstage();

const score = side => `${scoreText(side.score)}${side.settled ? '' : '!'}`.padStart(9);
const width = Math.max(4, ...rows.map(r => r.file.length));
console.log(
    `${'note'.padEnd(width)}   ${'second'.padStart(9)} ${'first'.padStart(9)}  without        moved second | moved first`,
);
for (const { file, second, keys, first } of rows)
    console.log(
        `${file.padEnd(width)}   ${score(second)} ${score(first)}  ${(keys.join(',') || '-').padEnd(14)} ${movedText(second.moved) || '-'} | ${movedText(first.moved) || '-'}`,
    );
console.log(
    'layout shift score of the second visit, and of the first visit to a copy without the properties its first render writes; ! marks a note that never went quiet',
);
const failing = [
    ...rows
        .filter(r => r.second.score > 0)
        .map(r => `${r.file}: the second visit shifts by ${scoreText(r.second.score)}`),
    ...rows
        .filter(r => r.first.score > 0)
        .map(r => `${r.file}: the first visit to a copy shifts by ${scoreText(r.first.score)}`),
];
for (const line of failing) console.log(`FAIL ${line}`);
process.exitCode = failing.length ? 1 : 0;
cdp.close();
