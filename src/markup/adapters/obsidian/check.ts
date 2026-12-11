import { App, Modal, Notice, TFile } from 'obsidian';
import { Source } from '../../authoring/source';
import { check, Problem } from '../../view/check';
import { ComposedHost } from './composed-host';

const opening = /^\s*(`{3,}|~{3,})component(\s.*)?$/;

/** Every `component` fence of every note, as its block is given it, then the components folder's definition files. */
export async function vaultSources(app: App, composed: ComposedHost): Promise<Source[]> {
    const fences: Source[] = [];
    for (const file of app.vault.getMarkdownFiles()) {
        const blocks = (app.metadataCache.getFileCache(file)?.sections ?? []).filter(
            section => section.type === 'code',
        );
        if (!blocks.length) continue;
        const lines = (await app.vault.cachedRead(file)).split('\n').map(line => line.replace(/\r$/, ''));
        for (const {
            position: { start, end },
        } of blocks) {
            const fence = opening.exec(lines[start.line])?.[1];
            if (!fence) continue;
            const closed = end.line > start.line && lines[end.line].trim().startsWith(fence);
            fences.push({
                path: file.path,
                text: lines.slice(start.line + 1, closed ? end.line : end.line + 1).join('\n'),
                lineOffset: start.line + 1,
            });
        }
    }
    return [...fences, ...(await composed.folderSources()).filter(source => source.path.endsWith('.component'))];
}

/** The problems of sources against everything installed once the components folder has loaded. */
export async function checkSources(composed: ComposedHost, sources: Source[]): Promise<Problem[]> {
    await composed.ready();
    return check(composed.runtime.registry, sources);
}

/** Checks the whole vault, says how it went in a notice, and lists any problems in a modal. */
export async function reportCheck(app: App, composed: ComposedHost): Promise<void> {
    const started = performance.now(),
        sources = await vaultSources(app, composed),
        problems = await checkSources(composed, sources);
    const files = sources.filter(source => source.path.endsWith('.component')).length,
        blocks = sources.length - files;
    new Notice(
        `${problems.length} component problem${problems.length === 1 ? '' : 's'} in ${blocks} blocks and ${files} component files (${Math.round(performance.now() - started)} ms)`,
    );
    if (problems.length) new ProblemsModal(app, problems).open();
}

class ProblemsModal extends Modal {
    constructor(
        app: App,
        private problems: Problem[],
    ) {
        super(app);
    }
    onOpen(): void {
        this.titleEl.setText('Component problems');
        const list = this.contentEl.createEl('ul');
        for (const problem of this.problems) {
            const item = list.createEl('li'),
                place = `${problem.file}:${problem.line}:${problem.column}`;
            const file = this.app.vault.getAbstractFileByPath(problem.file);
            if (file instanceof TFile && file.extension === 'md')
                item.createEl('a', { text: place, href: '#' }).addEventListener('click', event => {
                    event.preventDefault();
                    this.close();
                    void this.app.workspace.getLeaf(false).openFile(file, { eState: { line: problem.line - 1 } });
                });
            else item.createEl('code', { text: place });
            item.createSpan({ text: ` ${problem.message}` });
        }
    }
    onClose(): void {
        this.contentEl.empty();
    }
}
