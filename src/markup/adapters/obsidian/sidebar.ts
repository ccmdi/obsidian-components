import { App, ItemView, Menu, Notice, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import { compile } from '../../authoring/compile';
import { Cell, Patch } from '../../kernel/cell';
import { Lifetime } from '../../kernel/lifetime';
import { CatalogEntry, catalogEntry, catalogOf } from '../../view/catalog';
import { ComposedHost, soleCall } from './composed-host';
import { chooseCall } from './dialogs';
import { callEdit } from './edit';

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
    onPaneMenu(menu: Menu, source: string): void {
        const edit =
            this.source &&
            callEdit(this.app, this.composed.libraries.modals, this.composed.runtime.registry, {
                path: MARKUP_SIDEBAR_VIEW,
                text: this.source,
            });
        if (edit)
            menu.addItem(item =>
                item
                    .setTitle('Edit component arguments')
                    .setIcon('settings')
                    .onClick(() =>
                        edit
                            .edit()
                            .then(async source => {
                                if (source === null) return;
                                await this.leaf.setViewState({
                                    type: MARKUP_SIDEBAR_VIEW,
                                    state: { source, state: this.state.value },
                                });
                                this.app.workspace.requestSaveLayout();
                            })
                            .catch(error => new Notice((error as Error).message)),
                    ),
            );
        super.onPaneMenu(menu, source);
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

/** Picks a component, fills in its arguments, and opens a sidebar hosting a call of it. */
export async function chooseSidebar(app: App, composed: ComposedHost): Promise<void> {
    const call = await chooseCall(
        app,
        composed.libraries.modals,
        'Open Component in Sidebar',
        catalogOf(composed.runtime.registry),
        'Open in Sidebar',
    );
    if (call) await openSidebar(app, { source: call, state: null });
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
