import { connect } from './cdp.mjs';

const runs = Number(process.argv[2] ?? 5);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const recorder = `(() => {
    const painted = window.__painted = {};
    const seen = new WeakSet();
    new MutationObserver(() => {
        for (const el of document.querySelectorAll('[data-component-key]')) {
            if (seen.has(el) || !el.firstElementChild) continue;
            seen.add(el);
            const key = el.dataset.componentKey;
            (painted[key] ??= []).push(Math.round(performance.now()));
        }
    }).observe(document, { childList: true, subtree: true });
})()`;

const cdp = await connect();
await cdp.send('Page.enable');
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: recorder });

const samples = [];
for (let i = 0; i < runs; i++) {
    await cdp.send('Page.reload', {});
    await sleep(12000);
    const painted = await cdp.evaluate('window.__painted');
    const last = Math.max(...Object.values(painted).flat());
    samples.push({ last, painted });
    console.log(`run ${i + 1}: all painted by ${last}ms (${Object.keys(painted).length} kinds)`);
}
const lasts = samples.map(s => s.last).sort((a, b) => a - b);
console.log(`median ${lasts[Math.floor(lasts.length / 2)]}ms, min ${lasts[0]}ms, max ${lasts[lasts.length - 1]}ms`);
const keys = Object.keys(samples[0].painted).sort();
for (const key of keys) {
    const firsts = samples
        .map(s => s.painted[key]?.[0])
        .filter(v => v != null)
        .sort((a, b) => a - b);
    console.log(`  ${key.padEnd(20)} median first paint ${firsts[Math.floor(firsts.length / 2)]}ms`);
}
cdp.close();
