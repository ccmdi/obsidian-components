/**
 * What a host-made element draws into its anchor from now on: the nodes the anchor gains, comments aside, since they mark what the block placed there.
 * The element shares its anchor with nothing that renders after it.
 */
export function drawing(anchor: Element): { clear(): void } {
    const before = new Set(Array.from(anchor.childNodes));
    return {
        clear: () => {
            for (const node of Array.from(anchor.childNodes))
                if (!before.has(node) && node.nodeType !== 8) anchor.removeChild(node);
        },
    };
}
