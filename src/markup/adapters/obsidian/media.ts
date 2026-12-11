import { App, FileSystemAdapter, TAbstractFile, TFile } from 'obsidian';
import { same } from '../../kernel/cell';
import { Lifetime } from '../../kernel/lifetime';
import { Resource } from '../../kernel/resources';

/** The intrinsic size of an image or video, as the browser lays it out: EXIF orientation applied. */
export interface MediaSize {
    width: number;
    height: number;
}
/** What a file's leading bytes say of its size: the size, that the bytes end before it, or nothing because the format is not read here. */
export type Header = MediaSize | 'short' | 'unknown';

const kinds: Record<string, 'image' | 'video'> = {
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    webp: 'image',
    svg: 'image',
    bmp: 'image',
    avif: 'image',
    mp4: 'video',
    webm: 'video',
    ogv: 'video',
    mov: 'video',
    mkv: 'video',
};
const PREFIX = 65536;

const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32be = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
const ascii = (b: Uint8Array, at: number, length: number) => String.fromCharCode(...b.subarray(at, at + length));
const sized = (width: number, height: number): Header => (width > 0 && height > 0 ? { width, height } : 'unknown');

function png(b: Uint8Array): Header {
    if (b.length < 24) return 'short';
    return ascii(b, 12, 4) === 'IHDR' ? sized(u32be(b, 16), u32be(b, 20)) : 'unknown';
}

function gif(b: Uint8Array): Header {
    return b.length < 10 ? 'short' : sized(u16le(b, 6), u16le(b, 8));
}

function webp(b: Uint8Array): Header {
    if (b.length < 30) return 'short';
    switch (ascii(b, 12, 4)) {
        case 'VP8 ':
            return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a
                ? sized(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff)
                : 'unknown';
        case 'VP8L': {
            if (b[20] !== 0x2f) return 'unknown';
            const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
            return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        }
        case 'VP8X':
            return sized(u24le(b, 24) + 1, u24le(b, 27) + 1);
        default:
            return 'unknown';
    }
}

/** The EXIF orientation in an APP1 segment's data, 1 when it names none; short when its first directory runs past the bytes. */
function orientation(b: Uint8Array, data: number, end: number): number | 'short' {
    if (end - data < 14 || ascii(b, data, 6) !== 'Exif\0\0') return end > b.length ? 'short' : 1;
    const tiff = data + 6,
        little = ascii(b, tiff, 2) === 'II';
    const u16 = (at: number) => (little ? u16le(b, at) : u16be(b, at));
    const u32 = (at: number) => (little ? u16le(b, at) + u16le(b, at + 2) * 65536 : u32be(b, at));
    const directory = tiff + u32(tiff + 4);
    if (directory + 2 > b.length) return 'short';
    const entries = u16(directory);
    if (directory + 2 + entries * 12 > b.length) return 'short';
    for (let entry = directory + 2; entry < directory + 2 + entries * 12; entry += 12)
        if (u16(entry) === 0x0112) return u16(entry + 8);
    return 1;
}

const startOfFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function jpeg(b: Uint8Array): Header {
    let at = 2,
        turned = 1;
    for (;;) {
        if (at + 4 > b.length) return 'short';
        if (b[at] !== 0xff) return 'unknown';
        const marker = b[at + 1];
        if (marker === 0xff) {
            at++;
            continue;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
            at += 2;
            continue;
        }
        if (marker === 0xd9 || marker === 0xda) return 'unknown';
        const end = at + 2 + u16be(b, at + 2);
        if (startOfFrame(marker)) {
            if (at + 9 > b.length) return 'short';
            const height = u16be(b, at + 5),
                width = u16be(b, at + 7);
            return turned >= 5 && turned <= 8 ? sized(height, width) : sized(width, height);
        }
        if (marker === 0xe1 && turned === 1) {
            const found = orientation(b, at + 4, end);
            if (found === 'short') return 'short';
            turned = found;
        }
        at = end;
    }
}

function svg(b: Uint8Array): Header {
    const root = /<svg\b[^>]*>/.exec(new TextDecoder().decode(b.subarray(0, 4096)))?.[0];
    if (!root) return 'unknown';
    const length = (name: string) =>
        Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`).exec(root)?.[1] ?? NaN);
    const width = length('width'),
        height = length('height');
    return Number.isFinite(width) && Number.isFinite(height) ? sized(width, height) : 'unknown';
}

/** The size the leading bytes of a PNG, JPEG, GIF, WebP or SVG file give, without decoding any pixel. */
export function headerSize(b: Uint8Array): Header {
    if (b.length >= 8 && u32be(b, 0) === 0x89504e47 && u32be(b, 4) === 0x0d0a1a0a) return png(b);
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
    if (b.length >= 6 && /^GIF8[79]a$/.test(ascii(b, 0, 6))) return gif(b);
    if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return webp(b);
    if (b.length < 12) return 'short';
    return svg(b);
}

const kindOf = (file: TAbstractFile) => (file instanceof TFile ? kinds[file.extension.toLowerCase()] : undefined);

/** The first `count` bytes where the adapter reads part of a file, else all of it. */
async function leadingBytes(app: App, file: TFile, count: number): Promise<Uint8Array> {
    const adapter = app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return new Uint8Array(await app.vault.readBinary(file));
    const fs = (require('fs') as typeof import('fs')).promises,
        handle = await fs.open(adapter.getFullPath(file.path), 'r');
    try {
        const buffer = new Uint8Array(Math.min(count, file.stat.size)),
            { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/** What the browser reports once it has loaded a file's metadata off screen; null when it cannot. */
function loadedSize(url: string, kind: 'image' | 'video', lifetime: Lifetime): Promise<MediaSize | null> {
    return new Promise(resolve => {
        const element =
            kind === 'video'
                ? Object.assign(document.createElement('video'), { preload: 'metadata', muted: true })
                : new Image();
        const stop = lifetime.own(() => {
            element.removeAttribute('src');
            if (element instanceof HTMLVideoElement) element.load();
        });
        const settle = (width: number, height: number) => {
            stop();
            resolve(width > 0 && height > 0 ? { width, height } : null);
        };
        if (element instanceof HTMLVideoElement)
            element.onloadedmetadata = () => settle(element.videoWidth, element.videoHeight);
        else element.onload = () => settle(element.naturalWidth, element.naturalHeight);
        element.onerror = () => settle(0, 0);
        element.src = url;
    });
}

async function measure(app: App, file: TFile, kind: 'image' | 'video', lifetime: Lifetime): Promise<MediaSize | null> {
    if (kind === 'image') {
        const leading = await leadingBytes(app, file, PREFIX);
        let header = headerSize(leading);
        if (header === 'short' && leading.length < file.stat.size)
            header = headerSize(new Uint8Array(await app.vault.readBinary(file)));
        if (typeof header === 'object') return header;
    }
    return loadedSize(app.vault.getResourcePath(file), kind, lifetime);
}

/**
 * The intrinsic size of an image or video file in the vault, null when neither its header nor the browser gives one.
 * Keyed by the file's path, modification time and size, so a changed file is a new question; every such file is measured ahead of any read.
 */
export function mediaSize(app: App): Resource<{ path: string }, MediaSize | null> {
    const file = (path: string) => app.vault.getAbstractFileByPath(path);
    return {
        key: ({ path }) => {
            const found = file(path);
            return JSON.stringify(found instanceof TFile ? [path, found.stat.mtime, found.stat.size] : [path]);
        },
        equal: same,
        kept: true,
        open({ path }, sink, lifetime) {
            const found = file(path),
                kind = found && kindOf(found);
            if (!kind) throw new Error(`No image or video at ${path}`);
            const publish = () =>
                measure(app, found as TFile, kind, lifetime).then(
                    size => {
                        if (!lifetime.disposed) sink.ready(size);
                    },
                    error => {
                        if (!lifetime.disposed) sink.fail(error);
                    },
                );
            const ref = app.vault.on('modify', changed => {
                if (changed === found) void publish();
            });
            lifetime.own(() => app.vault.offref(ref));
            void publish();
        },
        ahead(want, lifetime) {
            const wanted = (found: TAbstractFile) => {
                if (kindOf(found)) want({ path: found.path });
            };
            app.workspace.onLayoutReady(() => {
                if (lifetime.disposed) return;
                for (const event of ['create', 'modify', 'rename'] as const) {
                    const ref = app.vault.on(event as 'create', wanted);
                    lifetime.own(() => app.vault.offref(ref));
                }
                app.vault.getFiles().forEach(wanted);
            });
        },
    };
}
