import { App, PluginSettingTab, Setting } from 'obsidian';
import type ComponentsPlugin from './main';

export interface ComponentsSettings {
    defaultContainerMargin: number;
    componentsFolder: string;
    trustScripts: boolean;
}

interface EarlierSettings {
    enableJsExecution?: boolean;
    componentStates?: { ojs?: boolean };
}

const DEFAULT_SETTINGS: ComponentsSettings = { defaultContainerMargin: 6, componentsFolder: '', trustScripts: false };

/** The settings a saved record holds, each one it lacks at its default; anything else it holds is left behind. */
export const loadedSettings = (saved: (Partial<ComponentsSettings> & EarlierSettings) | null): ComponentsSettings => ({
    defaultContainerMargin: saved?.defaultContainerMargin ?? DEFAULT_SETTINGS.defaultContainerMargin,
    componentsFolder: saved?.componentsFolder ?? DEFAULT_SETTINGS.componentsFolder,
    trustScripts:
        saved?.trustScripts ?? saved?.componentStates?.ojs ?? saved?.enableJsExecution ?? DEFAULT_SETTINGS.trustScripts,
});

export class ComponentsSettingTab extends PluginSettingTab {
    constructor(
        app: App,
        private plugin: ComponentsPlugin,
    ) {
        super(app, plugin);
    }

    display(): void {
        const { containerEl } = this,
            { settings } = this.plugin;
        containerEl.empty();

        new Setting(containerEl)
            .setName('Container margin')
            .setDesc('Space around each component, in pixels.')
            .addText(text =>
                text
                    .setPlaceholder(String(DEFAULT_SETTINGS.defaultContainerMargin))
                    .setValue(String(settings.defaultContainerMargin))
                    .onChange(async value => {
                        settings.defaultContainerMargin = parseInt(value) || DEFAULT_SETTINGS.defaultContainerMargin;
                        await this.plugin.saveSettings();
                        this.plugin.updateGlobalStyles();
                    }),
            );

        new Setting(containerEl)
            .setName('Components folder')
            .setDesc('Vault folder your .component, .css and package .js files load from.')
            .addText(text => {
                text.setPlaceholder('Files/JS/components')
                    .setValue(settings.componentsFolder)
                    .onChange(async value => {
                        settings.componentsFolder = value.trim().replace(/\/+$/, '');
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener('change', () => this.plugin.reloadComponentsFolder());
            });

        new Setting(containerEl)
            .setName('Trust scripts')
            .setDesc('Run script elements and the .js packages of the components folder.')
            .addToggle(toggle =>
                toggle.setValue(settings.trustScripts).onChange(async value => {
                    settings.trustScripts = value;
                    await this.plugin.saveSettings();
                    await this.plugin.loadPackages();
                }),
            );
    }
}
