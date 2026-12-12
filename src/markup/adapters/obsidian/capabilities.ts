import { App, getIcon, Notice, TFile } from 'obsidian';
import { promptValue } from './dialogs';
import { useNavigation, useTemplate } from './navigation';
import { Package } from '../../package';
import { pure } from '../../pure';
import { Resource } from '../../kernel/resources';
import { NoteProperty } from '../../view/evaluate';
import { bookmarkFunctions, bookmarks, openBookmark } from './bookmarks';
import { chartElement, chartLibrary } from './chart';
import { clock, elementWidth, vaultEntry } from './local';
import { linkStats } from './links';
import { markdownElement, markdownForm } from './markdown';
import { DailyNotes, dailyNotePath, dailyNoteSettings, openDailyNote } from './daily-notes';
import { mediaSize } from './media';
import { embedTargets, noteBody, noteLink, noteSection, noteTasks, taskNotes, tick } from './notes';
import { deviceLocation } from './device';
import { propertyLocation } from './properties';
import { queryRows } from './rows';
import { Scripts } from './scripts';
import { scriptElement, ScriptHost } from './script';

const webUrl = (raw: unknown): string | null =>
    typeof raw === 'string' && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : null;

/** The vault file a property value names: a link object, a wikilink or link text resolved from `sourcePath`, or a vault path; null for a web URL. */
function linkedFile(app: App, value: unknown, sourcePath: string): TFile | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw == null || webUrl(raw)) return null;
    const file = (path: unknown) => {
        const found = app.vault.getAbstractFileByPath(path as string);
        return found instanceof TFile ? found : null;
    };
    if (typeof raw === 'object') {
        const link = raw as { path?: unknown; file?: { path?: unknown } };
        const path = link.path || link.file?.path;
        return path ? file(path) : null;
    }
    const text = String(raw).trim();
    if (!text) return null;
    const target = /^!?\[\[(.+?)(?:\|.*)?\]\]$/.exec(text)?.[1] ?? text;
    return app.metadataCache.getFirstLinkpathDest(target, sourcePath || '/') ?? file(target);
}

/** A browser URL for an image property value: a web URL as it is, else the vault file it names. */
function imageUrl(app: App, value: unknown, sourcePath: string): string | null {
    const linked = linkedFile(app, value, sourcePath);
    return linked ? app.vault.getResourcePath(linked) : webUrl(Array.isArray(value) ? value[0] : value);
}

export function obsidianPackage(app: App, property: Resource<NoteProperty, unknown>, scriptHost: ScriptHost): Package {
    const scripts = new Scripts();
    return {
        namespace: 'obsidian',
        sources: [],
        functions: {
            dateFormat: pure(['value', 'pattern'], ({ value, pattern }) =>
                window.moment(typeof value === 'number' ? value : String(value)).format(String(pattern)),
            ),
            timestamp: pure(['value'], ({ value }) => {
                const parsed = window.moment(value as string);
                return parsed.isValid() ? parsed.valueOf() : null;
            }),
            image: pure(['value', 'sourcePath'], ({ value, sourcePath }) =>
                imageUrl(app, value, String(sourcePath ?? '')),
            ),
            filePath: pure(
                ['value', 'sourcePath'],
                ({ value, sourcePath }) => linkedFile(app, value, String(sourcePath ?? ''))?.path ?? null,
            ),
            ...bookmarkFunctions,
            /** The obsidian:// address that opens a search of the vault for a query. */
            searchUrl: pure(['query'], ({ query }) => `obsidian://search?query=${encodeURIComponent(String(query))}`),
            dailyNotePath: pure(['settings', 'date'], ({ settings, date }) =>
                dailyNotePath(settings as DailyNotes, String(date)),
            ),
            embedTargets: pure(['element'], ({ element }) => embedTargets(element as Element)),
        },
        resources: {
            clock,
            property,
            propertyLocation: propertyLocation(app),
            rows: queryRows(app),
            entry: vaultEntry(app),
            mediaSize: mediaSize(app),
            width: elementWidth(),
            tasks: noteTasks(app),
            taskNotes: taskNotes(app),
            section: noteSection(app),
            bookmarks: bookmarks(app),
            dailyNotes: dailyNoteSettings(app),
            device: deviceLocation(app),
            linkStats: linkStats(app),
            body: noteBody(app),
            noteLink: noteLink(app),
        },
        commands: {
            openOrCreate: ({ folder, name, template }) => {
                if (typeof name !== 'string' || !name) throw new Error('openOrCreate requires a note name');
                return useTemplate(app, String(template ?? ''), String(folder ?? ''), name);
            },
            open: ({ path, newTab }) => {
                if (typeof path !== 'string' || !path) throw new Error('open requires a note path');
                return useNavigation(app, path, newTab === true);
            },
            /** Opens a link's target as Obsidian resolves link text from the note it is written in. */
            openLink: ({ target, source, newTab }) => {
                if (typeof target !== 'string' || !target || typeof source !== 'string')
                    throw new Error('openLink requires a link target and the path it is written in');
                return app.workspace.openLinkText(target, source, newTab === true);
            },
            openBookmark: openBookmark(app),
            /** The text entered in a one-field modal opened with a title and an initial value; null when it is dismissed or left blank. */
            prompt: async ({ title, value }) => {
                const entered = await promptValue(app, { title: String(title ?? ''), initial: String(value ?? '') });
                return entered === null || entered.trim() === '' ? null : entered;
            },
            notice: ({ message }) => {
                new Notice(String(message));
            },
            uniqueId: () => crypto.randomUUID(),
            tick: tick(app),
            openDailyNote: openDailyNote(app),
            /** Opens the global search with a query. */
            search: ({ query }) => {
                if (typeof query !== 'string' || !query) throw new Error('search requires a query');
                app.internalPlugins.getPluginById('global-search').instance.openGlobalSearch(query);
            },
            /** Opens a web address outside Obsidian, in the system browser. */
            openExternal: ({ url }) => {
                const address = webUrl(url);
                if (!address) throw new Error('openExternal requires a web address');
                window.open(address, '_blank');
            },
        },
        elements: {
            icon: {
                args: { name: { type: 'string', required: true, params: {} } },
                make: ({ name }) => ({ node: getIcon(String(name)) }),
            },
            chart: chartElement(chartLibrary(scripts)),
            markdown: markdownElement(app),
            script: scriptElement(app, scripts, scriptHost),
        },
        schemas: { markdownForm },
    };
}
