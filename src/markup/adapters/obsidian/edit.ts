import { App, Menu, Notice, Plugin, TFile } from 'obsidian';
import { compile } from '../../authoring/compile';
import { MarkupElement, parseMarkup } from '../../authoring/markup';
import { attributeValue, patchAttributes } from '../../authoring/patch';
import { Source } from '../../authoring/source';
import { Attribute } from '../../authoring/tokenizer';
import { compileExpression } from '../../expression';
import { catalogEntry, writable } from '../../view/catalog';
import { Registry } from '../../view/registry';
import { ComposedHost, NoteBlock, soleCall } from './composed-host';
import { fillForm, Modals } from './dialogs';

/** An edit of a source whose root is one call: the title of what it calls, and the source with that call's arguments edited; null when dismissed. */
export interface CallEdit {
    title: string;
    edit(): Promise<string | null>;
}

/** An attribute's value as the form shows it: a literal's text, an expression's value when it is a constant text, number or boolean, else as written. */
function shown(registry: Registry, source: Source, imports: Record<string, string>, { value }: Attribute): string {
    if (value.kind === 'literal') return value.text;
    if (value.kind === 'interpolation') return source.text.slice(value.span.start + 1, value.span.end - 1);
    const constant = registry.constant(
        { kind: 'expression', code: compileExpression(value.text), span: value.span },
        imports,
        'vault',
    );
    return constant && ['string', 'number', 'boolean'].includes(typeof constant.value)
        ? String(constant.value)
        : source.text.slice(value.span.start, value.span.end);
}

/**
 * The edit of a source whose root is one call of a definition with arguments the form shows; undefined for any other source. The form opens on the
 * call's attributes, and only those a person changes are written back, everything else in the source kept as written.
 */
export function callEdit(app: App, modals: Modals, registry: Registry, source: Source): CallEdit | undefined {
    let name: string | undefined, imports: Record<string, string>;
    try {
        const program = compile(source);
        name = soleCall(program);
        imports = program.imports;
    } catch {
        return undefined;
    }
    const entry = name === undefined ? undefined : catalogEntry(registry, name, imports);
    const args = entry?.args.filter(writable) ?? [];
    if (!entry || !args.length) return undefined;
    const element = parseMarkup(source).children.find(
        (node): node is MarkupElement => node.kind === 'element' && node.name === name,
    )!;
    const opened = Object.fromEntries(
        element.attributes
            .filter(attribute => args.some(arg => arg.name === attribute.name))
            .map(attribute => [attribute.name, shown(registry, source, imports, attribute)]),
    );
    return {
        title: entry.title,
        edit: async () => {
            const changed = await fillForm(app, modals, entry.title, args, opened, 'Update');
            return (
                changed &&
                patchAttributes(
                    source,
                    element.id,
                    Object.entries(changed).map(([name, value]) => ({
                        name,
                        value: value === undefined ? null : attributeValue(value),
                    })),
                )
            );
        },
    };
}

/** A note's text with a block's body, found where its fence sits, replaced; it refuses when the body there is no longer the block's text. */
export function rewriteBlock(data: string, section: { lineStart: number; lineEnd: number }, from: string, to: string) {
    const lines = data.split('\n');
    if (lines.slice(section.lineStart + 1, section.lineEnd).join('\n') !== from)
        throw new Error('The block changed while it was being edited');
    return [...lines.slice(0, section.lineStart + 1), to, ...lines.slice(section.lineEnd)].join('\n');
}

/** Offers "Edit" on a right click of a note block whose root is one call: in the editor's menu, or in reading view a menu of its own. */
export function editBlocks(plugin: Plugin, composed: ComposedHost): void {
    const app = plugin.app;
    let clicked: { title: string; run(): void } | undefined;
    const offer = (menu: Menu, { title, run }: { title: string; run(): void }) =>
        menu.addItem(item => item.setTitle(`Edit ${title}`).setIcon('pencil').onClick(run));
    plugin.registerDomEvent(
        document,
        'contextmenu',
        event => {
            const target = event.target instanceof Element ? event.target : null,
                el = target?.closest('.component'),
                block = el ? composed.blocks.get(el) : undefined,
                edit = block && callEdit(app, composed.libraries.modals, composed.runtime.registry, block);
            clicked = block && edit && { title: edit.title, run: () => void rewrite(app, block, edit) };
            if (!clicked || target!.closest('.cm-editor, .markdown-source-view')) return;
            event.preventDefault();
            const menu = new Menu();
            offer(menu, clicked);
            menu.showAtMouseEvent(event);
        },
        true,
    );
    plugin.registerEvent(
        app.workspace.on('editor-menu', menu => {
            if (!clicked) return;
            menu.addSeparator();
            offer(menu, clicked);
        }),
    );
}

/** A note block's call edited, and the edit written into its note where its fence sits. */
async function rewrite(app: App, block: NoteBlock, edit: CallEdit): Promise<void> {
    try {
        const text = await edit.edit(),
            section = block.section(),
            file = app.vault.getAbstractFileByPath(block.path);
        if (text === null) return;
        if (!section || !(file instanceof TFile)) throw new Error('This block cannot be found in its note');
        await app.vault.process(file, data => rewriteBlock(data, section, block.text, text));
    } catch (error) {
        new Notice((error as Error).message);
    }
}
