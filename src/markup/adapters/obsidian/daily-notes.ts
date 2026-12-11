import { App, normalizePath, TFile } from 'obsidian';
import { same } from '../../kernel/cell';
import { Resource } from '../../kernel/resources';
import { Command } from '../../view/registry';

/** Where daily notes live and how they are named and made: a folder (the vault root when blank), a date format and a template path. */
export interface DailyNotes {
    folder: string;
    format: string;
    template: string;
}
interface DailyNotesInstance {
    options: { folder?: string; format?: string; template?: string };
    getDailyNote(date: unknown): Promise<TFile | null | undefined>;
}

const defaults: DailyNotes = { folder: '', format: 'YYYY-MM-DD', template: '' };

function dailyNotesPlugin(app: App): DailyNotesInstance | null {
    const plugin = app.internalPlugins.getPluginById('daily-notes');
    return plugin?.enabled ? (plugin.instance as DailyNotesInstance) : null;
}

/** The core Daily notes plugin's settings as its own options hold them, the plugin's defaults while it is not enabled. */
function dailyNotes(app: App): DailyNotes {
    const options = dailyNotesPlugin(app)?.options;
    if (!options) return defaults;
    const folder = options.folder?.trim() ? normalizePath(options.folder) : '';
    return {
        folder: folder === '/' ? '' : folder,
        format: options.format || defaults.format,
        template: options.template ?? '',
    };
}

/** The path of the daily note of a calendar day: its date in the format, in the folder. */
export function dailyNotePath(settings: DailyNotes, date: string): string {
    const day = window.moment(date, 'YYYY-MM-DD', true);
    if (!day.isValid()) throw new Error(`No calendar day ${date}`);
    return `${settings.folder ? `${settings.folder}/` : ''}${day.format(settings.format)}.md`;
}

export function dailyNoteSettings(app: App): Resource<Record<string, never>, DailyNotes> {
    return { key: () => '', equal: same, open: (_input, sink) => sink.ready(dailyNotes(app)) };
}

/**
 * Opens the daily note of a calendar day, in a new tab with `newTab`; a missing one is made first in its folder, created when missing,
 * by the Daily notes plugin from its template, or empty while the plugin is not enabled.
 */
export function openDailyNote(app: App): Command {
    return async ({ date, newTab }) => {
        if (typeof date !== 'string') throw new Error('openDailyNote requires a calendar day');
        const path = dailyNotePath(dailyNotes(app), date),
            plugin = dailyNotesPlugin(app);
        let note = app.vault.getFileByPath(path);
        if (!note) {
            const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')));
            if (folder && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
            note = plugin
                ? ((await plugin.getDailyNote(window.moment(date, 'YYYY-MM-DD', true))) ?? null)
                : await app.vault.create(path, '');
        }
        if (!note) throw new Error(`Could not create the daily note ${path}`);
        await app.workspace.getLeaf(newTab === true).openFile(note);
    };
}
