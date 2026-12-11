import { App, getAllTags } from 'obsidian';
import { same } from '../../kernel/cell';
import { Resource } from '../../kernel/resources';

/** A note as link statistics count it: its links as written, each with whether it resolves, and the counts of its tags and characters. */
export interface LinkedPage {
    path: string;
    basename: string;
    size: number;
    mtime: number;
    tags: number;
    links: { link: string; displayText?: string; resolved: boolean }[];
}
/** One note's links: `link` is its name, as a wikilink to it is written. */
export interface PageLinks {
    file: string;
    link: string;
    outlinks: number;
    internalOutlinks: number;
    unresolvedOutlinks: number;
    inlinks: number;
    tags: number;
    size: number;
}
export interface LinkStatistics {
    totalPages: number;
    linkCounts: PageLinks[];
    topMissingLinks: { name: string; count: number }[];
    totalOutlinks: number;
    totalInternalLinks: number;
    totalUnresolvedLinks: number;
    islands: PageLinks[];
    wellConnected: PageLinks[];
    hubs: PageLinks[];
    authorities: PageLinks[];
    deadEnds: PageLinks[];
    orphans: PageLinks[];
    notesWithContent: PageLinks[];
    substantialNotes: number;
    shortNotes: number;
    developedNotes: number;
    recentlyActive: number;
    staleNotes: number;
    totalTags: number;
    taggedNotes: number;
    totalSize: number;
    avgSize: number;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000,
    STALE_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The link statistics of the notes of a folder: links in by the vault's resolved link counts, from those notes, or from any file for the whole vault (an empty folder),
 * links out as written, the thirty names most
 * linked that resolve to no note, the notes in each category of linking and of size, and how many changed within a week or not for ninety days of `now`.
 */
export function linkStatistics(
    folder: string,
    pages: LinkedPage[],
    resolvedLinks: Record<string, Record<string, number>>,
    now: number,
): LinkStatistics {
    const paths = new Set(pages.map(page => page.path)),
        inlinks = new Map<string, number>(),
        missing = new Map<string, number>();
    for (const [source, targets] of Object.entries(resolvedLinks)) {
        if (folder && !paths.has(source)) continue;
        for (const [target, count] of Object.entries(targets))
            if (paths.has(target)) inlinks.set(target, (inlinks.get(target) ?? 0) + count);
    }
    const linkCounts = pages.map((page): PageLinks => {
        let internalOutlinks = 0;
        for (const link of page.links) {
            if (link.resolved) {
                internalOutlinks++;
                continue;
            }
            const name = link.displayText || link.link.replace(/\.md$/, '');
            if (name) missing.set(name, (missing.get(name) ?? 0) + 1);
        }
        return {
            file: page.basename,
            link: page.basename,
            outlinks: page.links.length,
            internalOutlinks,
            unresolvedOutlinks: page.links.length - internalOutlinks,
            inlinks: inlinks.get(page.path) ?? 0,
            tags: page.tags,
            size: page.size,
        };
    });
    const total = (count: (page: PageLinks) => number) => linkCounts.reduce((sum, page) => sum + count(page), 0);
    const which = (test: (page: PageLinks) => boolean) => linkCounts.filter(test);
    const by = (count: (page: PageLinks) => number) => (a: PageLinks, b: PageLinks) => count(b) - count(a);
    const notesWithContent = which(page => page.size > 0),
        shortNotes = which(page => page.size > 0 && page.size < 200).length,
        totalSize = total(page => page.size);
    return {
        totalPages: pages.length,
        linkCounts,
        topMissingLinks: [...missing]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 30)
            .map(([name, count]) => ({ name, count })),
        totalOutlinks: total(page => page.outlinks),
        totalInternalLinks: total(page => page.internalOutlinks),
        totalUnresolvedLinks: total(page => page.unresolvedOutlinks),
        islands: which(page => page.inlinks === 0 && page.outlinks === 0),
        wellConnected: which(page => page.inlinks >= 3 && page.internalOutlinks >= 3),
        hubs: which(page => page.internalOutlinks >= 5).sort(by(page => page.internalOutlinks)),
        authorities: which(page => page.inlinks >= 3).sort(by(page => page.inlinks)),
        deadEnds: which(page => page.inlinks > 0 && page.outlinks === 0).sort(by(page => page.inlinks)),
        orphans: which(page => page.inlinks === 0 && page.outlinks > 0).sort(by(page => page.outlinks)),
        notesWithContent,
        substantialNotes: which(page => page.size > 1000).length,
        shortNotes,
        developedNotes: notesWithContent.length - shortNotes,
        recentlyActive: pages.filter(page => now - page.mtime < WEEK_MS).length,
        staleNotes: pages.filter(page => now - page.mtime > STALE_MS).length,
        totalTags: total(page => page.tags),
        taggedNotes: which(page => page.tags > 0).length,
        totalSize,
        avgSize: pages.length > 0 ? totalSize / pages.length : 0,
    };
}

/** The link statistics of the notes whose path starts with a folder, or of every note without one; answered again whenever the vault's links are resolved or a note goes or moves. */
export function linkStats(app: App): Resource<{ folder: string }, LinkStatistics> {
    return {
        key: input => input.folder,
        equal: same,
        kept: true,
        open(input, sink, lifetime) {
            if (typeof input.folder !== 'string')
                throw new Error('linkStats requires a folder, empty for the whole vault');
            const publish = () =>
                sink.ready(
                    linkStatistics(
                        input.folder,
                        app.vault
                            .getMarkdownFiles()
                            .filter(file => file.path.startsWith(input.folder))
                            .map(file => {
                                const cache = app.metadataCache.getFileCache(file);
                                return {
                                    path: file.path,
                                    basename: file.basename,
                                    size: file.stat.size,
                                    mtime: file.stat.mtime,
                                    tags: cache ? (getAllTags(cache)?.length ?? 0) : 0,
                                    links: (cache?.links ?? []).map(link => ({
                                        link: link.link,
                                        displayText: link.displayText,
                                        resolved: !!app.metadataCache.getFirstLinkpathDest(link.link, file.path),
                                    })),
                                };
                            }),
                        app.metadataCache.resolvedLinks,
                        Date.now(),
                    ),
                );
            const resolved = app.metadataCache.on('resolved', publish);
            lifetime.own(() => app.metadataCache.offref(resolved));
            for (const ref of [app.vault.on('delete', publish), app.vault.on('rename', publish)])
                lifetime.own(() => app.vault.offref(ref));
            publish();
        },
    };
}
