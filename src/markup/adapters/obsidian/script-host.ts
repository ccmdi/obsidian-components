import { MarkdownPostProcessorContext } from 'obsidian';
import { ScriptHost } from './script';
import { scriptHelpers } from './script-helpers';

/** Scripts run while `trusted` answers true, with the helpers of `scriptHelpers` as their api and the context of their note. */
export const scriptHost = (trusted: () => boolean): ScriptHost => ({
    trusted,
    scope: (app, sourcePath) => ({
        ctx: {
            sourcePath,
            docId: `api:${sourcePath}`,
            frontmatter: {},
            addChild: () => {},
            getSectionInfo: () => null,
        } as unknown as MarkdownPostProcessorContext,
        api: scriptHelpers(app),
    }),
});
