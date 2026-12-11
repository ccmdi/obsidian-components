import type { Events, Plugin } from 'obsidian';
import { Highlight, highlight } from '../../authoring/highlight';

/** The api of the Code Highlight plugin, as far as a language needs it. */
interface CodeHighlight {
    register(language: string, highlight: (text: string) => Highlight[]): () => void;
}

/** Colours a fence language in the Code Highlight plugin whenever that plugin is loaded, whichever of the two loads first. */
export function highlightFences(plugin: Plugin, language: string): void {
    const offer = (api: CodeHighlight | undefined) => {
        if (api) plugin.register(api.register(language, highlight));
    };
    plugin.registerEvent(
        (plugin.app.workspace as Events).on('code-highlight:ready', api => offer(api as CodeHighlight)),
    );
    offer((plugin.app.plugins.plugins['code-highlight'] as { api?: CodeHighlight } | undefined)?.api);
}
