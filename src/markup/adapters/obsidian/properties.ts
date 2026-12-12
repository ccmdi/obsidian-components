import { App, TFile } from 'obsidian';
import { Cell, Conflict, Handle, partial, Patch, patchValue, same } from '../../kernel/cell';
import { Resource, Sink } from '../../kernel/resources';
import { NoteProperty } from '../../view/evaluate';

const key = (input: NoteProperty) => JSON.stringify([input.path, input.property]);

/** A missing property, or a note without frontmatter, reads as null. */
function frontmatterValue(app: App, file: TFile, property: string): unknown {
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
    return frontmatter && Object.prototype.hasOwnProperty.call(frontmatter, property)
        ? (frontmatter[property] ?? null)
        : null;
}

export function noteFile(app: App, path: string): TFile {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`No note at ${path}`);
    return file;
}

/** One frontmatter property of one note; a change to another property publishes an equal value and stays quiet. */
export function noteProperty(app: App): Resource<NoteProperty, unknown> {
    return {
        key,
        equal: same,
        open(input, sink, lifetime) {
            const file = noteFile(app, input.path),
                publish = () => sink.ready(frontmatterValue(app, file, input.property));
            const ref = app.metadataCache.on('changed', changed => {
                if (changed === file) publish();
            });
            lifetime.own(() => app.metadataCache.offref(ref));
            publish();
        },
    };
}

const locations = new WeakMap<TFile, Map<string, PropertyLocation>>();

/** A note property as this plugin last wrote it, while the metadata cache has yet to report that write. */
export function unreportedWrite(file: TFile, property: string): { value: unknown } | undefined {
    const location = locations.get(file)?.get(property);
    return location?.unreported ? { value: location.value } : undefined;
}

class PropertyLocation extends Cell {
    /** Values this Location wrote that the metadata cache has yet to report. */
    private written: unknown[] = [];
    private writes: Promise<unknown> = Promise.resolve();
    constructor(
        private app: App,
        private file: TFile,
        private property: string,
        value: unknown,
    ) {
        super(value);
    }
    get unreported(): boolean {
        return this.written.length > 0;
    }
    /** What the metadata cache reports: an own write still on its way back is not news, anything else is an outside change. */
    observe(value: unknown): void {
        if (same(value, this.value)) {
            this.written = [];
            return;
        }
        const echo = this.written.findIndex(own => same(own, value));
        if (echo !== -1) {
            this.written.splice(0, echo + 1);
            return;
        }
        this.written = [];
        this.publish(value);
        this.whole = this.revision;
    }
    commit(expected: number, patch: Patch): Promise<number> {
        const write = this.writes
            .catch(() => undefined)
            .then(async () => {
                if (partial(patch) ? expected < this.whole : expected !== this.revision)
                    throw new Conflict('Property changed; retry from its current value');
                const before = this.value,
                    next = patchValue(before, patch);
                this.written.push(next);
                try {
                    await this.app.fileManager.processFrontMatter(this.file, (frontmatter: Record<string, unknown>) => {
                        if (!same(frontmatter[this.property] ?? null, before))
                            throw new Conflict('Property changed before this edit could be saved');
                        frontmatter[this.property] = next;
                    });
                } catch (error) {
                    this.written = this.written.filter(own => own !== next);
                    throw error;
                }
                this.publish(next);
                if (!partial(patch)) this.whole = this.revision;
                return this.revision;
            });
        this.writes = write;
        return write;
    }
}

/** The one frontmatter write path: a revision-checked Location per note property, published as a Handle for `std/commit`. */
export function propertyLocation(app: App): Resource<NoteProperty, Handle> {
    return {
        key,
        equal: same,
        open(input, sink, lifetime) {
            if (!input.property || ['__proto__', 'prototype', 'constructor'].includes(input.property))
                throw new Error(`Invalid property name ${input.property}`);
            const file = noteFile(app, input.path),
                read = () => frontmatterValue(app, file, input.property);
            const location = new PropertyLocation(app, file, input.property, read()),
                byProperty = locations.get(file) ?? new Map<string, PropertyLocation>();
            locations.set(file, byProperty.set(input.property, location));
            lifetime.own(() => {
                if (byProperty.get(input.property) === location) byProperty.delete(input.property);
            });
            location.read.open(
                undefined,
                Sink.contramap(sink, () => location.handle()),
                lifetime,
            );
            const ref = app.metadataCache.on('changed', changed => {
                if (changed === file) location.observe(read());
            });
            lifetime.own(() => app.metadataCache.offref(ref));
        },
    };
}
