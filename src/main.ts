import { Plugin, MarkdownView, Notice } from 'obsidian';
import * as obsidian from 'obsidian';
import Muuri from 'muuri';
import { ComponentsSettings, ComponentsSettingTab, loadedSettings } from './settings';
import { registerFeedView, disposeAllFeeds } from './markup/adapters/obsidian/bases';
import { checkSources, reportCheck, vaultSources } from './markup/adapters/obsidian/check';
import { ComposedHost, fenced } from './markup/adapters/obsidian/composed-host';
import { ArgumentsModal, chooseCall, ConfirmationModal, PickModal } from './markup/adapters/obsidian/dialogs';
import { editBlocks } from './markup/adapters/obsidian/edit';
import { scriptHost } from './markup/adapters/obsidian/script-host';
import { uiStyles } from './markup/adapters/obsidian/script-helpers';
import {
    chooseSidebar,
    MARKUP_SIDEBAR_VIEW,
    MarkupSidebarView,
    revealWidgetSpace,
} from './markup/adapters/obsidian/sidebar';
import type { Package } from './markup/package';
import type { Source } from './markup/authoring/source';
import type { Problem } from './markup/view/check';
import { catalogOf } from './markup/view/catalog';

/** The plugin's api, at `app.plugins.plugins.components.api` and as `api` to the packages of the components folder. */
export interface ComponentsApi {
    /** Install a package: its markup, stylesheets, functions, resources and commands under its namespace. Returns the uninstall. */
    install(pkg: Package): () => void;
    /** Compiles sources, or every component block and component file of the vault, against what is installed, without rendering any. */
    check(sources?: Source[]): Promise<Problem[]>;
}

export default class ComponentsPlugin extends Plugin {
    settings: ComponentsSettings;
    api: ComponentsApi;
    private composed: ComposedHost;
    private packages: (() => void)[] = [];
    private globalStyleElement: HTMLStyleElement | null = null;

    async onload() {
        this.settings = loadedSettings(await this.loadData());
        const composed = (this.composed = new ComposedHost(this, () => this.settings.componentsFolder, {
            Grid: Muuri,
            modals: { form: ArgumentsModal, confirm: ConfirmationModal, pick: PickModal },
            scripts: scriptHost(() => this.settings.trustScripts),
        }));
        this.api = {
            install: pkg => composed.runtime.installPackage(pkg),
            check: async sources => checkSources(composed, sources ?? (await vaultSources(this.app, composed))),
        };
        registerFeedView(this);
        editBlocks(this, composed);
        this.addSettingTab(new ComponentsSettingTab(this.app, this));

        this.registerView(MARKUP_SIDEBAR_VIEW, leaf => new MarkupSidebarView(leaf, composed));

        this.addCommand({
            id: 'open-component-sidebar',
            name: 'Open component in sidebar',
            callback: () => {
                chooseSidebar(this.app, composed).catch(error => new Notice((error as Error).message));
            },
        });

        this.addCommand({
            id: 'place-component',
            name: 'Place component',
            editorCallback: editor => {
                chooseCall(
                    this.app,
                    composed.libraries.modals,
                    'Place component',
                    catalogOf(composed.runtime.registry),
                    'Insert code block',
                )
                    .then(call => {
                        if (call) editor.replaceSelection(fenced(call));
                    })
                    .catch(error => new Notice((error as Error).message));
            },
        });

        this.addCommand({
            id: 'check-components',
            name: 'Check components',
            callback: () => void reportCheck(this.app, composed),
        });

        this.addRibbonIcon('layout-grid', 'Open widget space', () => revealWidgetSpace(this.app));

        await this.loadPackages();
        for (const event of ['create', 'modify', 'delete'] as const) {
            this.registerEvent(
                this.app.vault.on(event as 'modify', file => {
                    if (this.isPackage(file.path)) void this.loadPackages();
                }),
            );
        }
        this.registerEvent(
            this.app.vault.on('rename', (file, oldPath) => {
                if (this.isPackage(file.path) || this.isPackage(oldPath)) void this.loadPackages();
            }),
        );
        this.updateGlobalStyles();
        this.registerRenderAll();
    }

    /**
     * Reading view virtualizes sections assuming vertical stacking, so notes that lay sections
     * out side by side (CSS grid/columns) get sections unloaded at wrong scroll offsets.
     * A `renderAll: true` frontmatter property widens that view's render window so every
     * section stays rendered.
     */
    private renderAllViews = new WeakSet<MarkdownView>();

    registerRenderAll() {
        const apply = () => {
            for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
                const view = leaf.view as MarkdownView;
                const renderer = (view.previewMode as any)?.renderer;
                if (!renderer) continue;

                const fm = view.file ? this.app.metadataCache.getFileCache(view.file)?.frontmatter : undefined;
                const wanted = !!fm?.renderAll;
                const applied = this.renderAllViews.has(view);

                if (wanted && !applied) {
                    renderer.renderExtraMinPx = 1e9;
                    this.renderAllViews.add(view);
                    renderer.queueRender?.();
                } else if (!wanted && applied) {
                    renderer.renderExtraMinPx = 500;
                    this.renderAllViews.delete(view);
                    renderer.queueRender?.();
                }
            }
        };

        this.registerEvent(this.app.workspace.on('layout-change', apply));
        this.registerEvent(this.app.workspace.on('file-open', apply));
        this.app.workspace.onLayoutReady(apply);
    }

    updateGlobalStyles() {
        if (this.globalStyleElement) {
            this.globalStyleElement.remove();
        }

        this.globalStyleElement = document.createElement('style');
        this.globalStyleElement.textContent = `
            .component:not(.in-sidebar) {
                margin: ${this.settings.defaultContainerMargin}px;
            }
            ${uiStyles}
        `;
        document.head.appendChild(this.globalStyleElement);
    }

    onunload() {
        disposeAllFeeds();
        if (this.globalStyleElement) {
            this.globalStyleElement.remove();
        }
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    /** Loads the components folder again: its markup and stylesheets, and its packages. */
    reloadComponentsFolder(): void {
        void this.composed.ready();
        void this.loadPackages();
    }

    private isPackage(path: string): boolean {
        const folder = this.settings.componentsFolder;
        return !!folder && path.startsWith(`${folder}/`) && path.endsWith('.js');
    }

    /** Runs every .js file in the components folder in name order while scripts are trusted; each run replaces the packages of the run before. */
    async loadPackages(): Promise<void> {
        const folder = this.settings.componentsFolder,
            adapter = this.app.vault.adapter;
        const paths =
            folder && this.settings.trustScripts && (await adapter.exists(folder))
                ? (await adapter.list(folder)).files.filter(path => path.endsWith('.js')).sort()
                : [];
        const sources = await Promise.all(paths.map(path => adapter.read(path)));
        this.packages.forEach(uninstall => uninstall());
        this.packages = [];
        const api: ComponentsApi = {
            install: pkg => {
                const uninstall = this.api.install(pkg);
                this.packages.push(uninstall);
                return uninstall;
            },
            check: sources => this.api.check(sources),
        };
        paths.forEach((path, i) => {
            try {
                new Function('api', 'app', 'obsidian', sources[i])(api, this.app, obsidian);
            } catch (error) {
                new Notice(`${path} failed: ${(error as Error).message}`);
                console.error(`[components] ${path}:`, error);
            }
        });
    }
}
