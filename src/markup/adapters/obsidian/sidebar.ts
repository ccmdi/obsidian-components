import { App, ItemView, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import { compile } from '../../authoring/compile';
import { Cell, Patch } from '../../kernel/cell';
import { Lifetime } from '../../kernel/lifetime';
import { CatalogEntry, catalogEntry, catalogOf } from '../../view/catalog';
import { ComposedHost, soleCall } from './composed-host';
import { editArguments, pickOne } from './dialogs';

export const MARKUP_SIDEBAR_VIEW = 'component-markup-sidebar';
/** What a sidebar keeps in its leaf's view state: the markup it hosts, and the state that markup keeps as `host.state`. */
export interface SidebarState {
    source: string;
    state: unknown;
}

/** A sidebar's state, asking Obsidian to save the workspace, which reads it back through the view's state, after each change. */
class ViewStateValue extends Cell<unknown> {
    constructor(private save: () => void) {
        super(null);
    }
    async commit(expected: number, patch: Patch): Promise<number> {
        const revision = await super.commit(expected, patch);
        this.save();
        return revision;
    }
}

/** Hosts one component source outside any note, following the note the user is looking at, with its source and state kept in its leaf. */
export class MarkupSidebarView extends ItemView {
    private source: string | undefined;
    private state = new ViewStateValue(() => this.app.workspace.requestSaveLayout());
    private hosted: Lifetime | undefined;
    private entry: CatalogEntry | undefined;
    constructor(
        leaf: WorkspaceLeaf,
        private composed: ComposedHost,
    ) {
        super(leaf);
    }
    getViewType(): string {
        return MARKUP_SIDEBAR_VIEW;
    }
    getDisplayText(): string {
        return this.entry?.title ?? 'Component';
    }
    getIcon(): string {
        return this.entry?.icon ?? 'puzzle';
    }
    getState(): Record<string, unknown> {
        return { source: this.source ?? '', state: this.state.value };
    }
    async setState(state: Partial<SidebarState>, result: ViewStateResult): Promise<void> {
        await super.setState(state, result);
        this.state.set(state.state ?? null);
        const source = state.source ?? '';
        if (source === this.source) return;
        this.source = source;
        this.hosted?.dispose();
        this.entry = undefined;
        this.contentEl.empty();
        delete this.contentEl.dataset.componentKey;
        this.contentEl.addClass('in-sidebar');
        const owner = (this.hosted = this.composed.runtime.lifetime.child());
        await this.composed.host({ path: MARKUP_SIDEBAR_VIEW, text: source }, this.contentEl, owner, {
            kind: 'sidebar',
            state: this.state,
        });
        const key = this.contentEl.dataset.componentKey;
        if (owner === this.hosted && key) this.entry = catalogEntry(this.composed.runtime.registry, key);
    }
    async onClose(): Promise<void> {
        this.hosted?.dispose();
    }
}

/** Opens a sidebar hosting a source in a leaf of the right sidebar. */
export async function openSidebar(app: App, state: SidebarState): Promise<void> {
    const leaf = app.workspace.getRightLeaf(false) ?? app.workspace.createLeafInParent(app.workspace.rightSplit, 0);
    await leaf.setViewState({ type: MARKUP_SIDEBAR_VIEW, state: { ...state } });
    await app.workspace.revealLeaf(leaf);
}

/** Text as a quoted attribute value, its braces escaped so it holds no expression. */
const quoted = (text: string) =>
    `"${text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;')}"`;

/** A call of a definition by the name a note reaches it by, its arguments written as attributes. */
const callSource = (name: string, values: Record<string, unknown>) =>
    `<${name}${Object.entries(values)
        .map(([key, value]) => ` ${key}=${typeof value === 'string' ? quoted(value) : `{${String(value)}}`}`)
        .join('')}/>`;

/** Picks a component, fills in its arguments, and opens a sidebar hosting a call of it. */
export async function chooseSidebar(app: App, composed: ComposedHost): Promise<void> {
    const picked = await pickOne(
        app,
        composed.libraries.modals,
        'Open Component in Sidebar',
        catalogOf(composed.runtime.registry).filter(entry => entry.description),
    );
    if (!picked) return;
    const values = picked.args.some(arg => ['string', 'number', 'boolean'].includes(arg.type))
        ? await editArguments(app, composed.libraries.modals, picked, {}, 'Open in Sidebar')
        : {};
    if (values) await openSidebar(app, { source: callSource(picked.name, values), state: null });
}

/** Reveals the sidebar holding a widget space, else opens one. */
export async function revealWidgetSpace(app: App): Promise<void> {
    const called = (source: unknown) => {
        try {
            return (
                typeof source === 'string' &&
                soleCall(compile({ path: MARKUP_SIDEBAR_VIEW, text: source })) === 'widget-space'
            );
        } catch {
            return false;
        }
    };
    const leaf = app.workspace
        .getLeavesOfType(MARKUP_SIDEBAR_VIEW)
        .find(held => called(held.getViewState().state?.source));
    if (leaf) await app.workspace.revealLeaf(leaf);
    else await openSidebar(app, { source: '<widget-space/>', state: null });
}
