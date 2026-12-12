import { test } from 'node:test';
import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { Cell } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore, Snapshot } from '../src/markup/kernel/resources';
import { installPackage } from '../src/markup/package';
import { Registry } from '../src/markup/view/registry';
import recipe from '../recipes/discord/index';
import { LanyardPresence, Presence, presence, SOCKET_URL } from '../recipes/discord/lanyard';
import { requests } from './mocks/obsidian';
import { builtins } from './builtins';
import { mountBlock } from './mount';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
};

/** A Lanyard socket the test plays the server of: what the client sent, and messages and closes it receives. */
class FakeSocket {
    static made: FakeSocket[] = [];
    readonly OPEN = 1;
    readonly CLOSED = 3;
    readyState = 1;
    sent: { op: number; d?: unknown }[] = [];
    closedBy: 'client' | 'server' | undefined;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    constructor(readonly url: string) {
        FakeSocket.made.push(this);
    }
    send(text: string): void {
        this.sent.push(JSON.parse(text));
    }
    close(): void {
        if (this.readyState === this.CLOSED) return;
        this.readyState = this.CLOSED;
        this.closedBy = 'client';
        this.onclose?.({ code: 1005 });
    }
    receive(message: unknown): void {
        this.onmessage?.({ data: JSON.stringify(message) });
    }
    hello(interval = 30000): void {
        this.receive({ op: 1, d: { heartbeat_interval: interval } });
    }
    serve(presence: LanyardPresence, event = 'INIT_STATE'): void {
        this.receive({ op: 0, t: event, d: presence });
    }
    drop(code: number): void {
        this.readyState = this.CLOSED;
        this.closedBy = 'server';
        this.onclose?.({ code });
    }
    fail(): void {
        this.onerror?.({});
    }
}
(globalThis as any).WebSocket = FakeSocket;
const latest = () => FakeSocket.made[FakeSocket.made.length - 1];

/** Timers the test advances by hand while it runs `use`; the real ones come back after. */
async function withTimers(
    use: (timers: { advance(ms: number): void; count(): number }) => void | Promise<void>,
): Promise<void> {
    const real = { setTimeout, clearTimeout, setInterval, clearInterval };
    const due = new Map<number, { at: number; every?: number; run: () => void }>();
    let now = 0,
        ids = 0;
    const add = (run: () => void, ms: number, every?: number) => {
        due.set(++ids, { at: now + ms, every, run });
        return ids;
    };
    Object.assign(globalThis, {
        setTimeout: (run: () => void, ms = 0) => add(run, ms),
        setInterval: (run: () => void, ms = 0) => add(run, ms, ms),
        clearTimeout: (id: number) => due.delete(id),
        clearInterval: (id: number) => due.delete(id),
    });
    const advance = (ms: number) => {
        const until = now + ms;
        for (;;) {
            const next = [...due.entries()]
                .filter(([, timer]) => timer.at <= until)
                .sort((a, b) => a[1].at - b[1].at)[0];
            if (!next) break;
            const [id, timer] = next;
            now = timer.at;
            if (timer.every) timer.at += timer.every;
            else due.delete(id);
            timer.run();
        }
        now = until;
    };
    try {
        await use({ advance, count: () => due.size });
    } finally {
        Object.assign(globalThis, real);
    }
}

/** The presence resource opened for a user, every answer it gives kept in order. */
function opened(userId = '100000000000000001') {
    const answers: Presence[] = [],
        lifetime = new Lifetime();
    presence.open(
        { userId },
        {
            ready: value => answers.push(value),
            pending: () => assert.fail('pending'),
            fail: error => assert.fail(String(error)),
        },
        lifetime,
    );
    return { answers, last: () => answers[answers.length - 1], lifetime };
}

const NOW = Date.UTC(2031, 5, 14, 10, 9, 30);
const user = { username: 'fernwick', display_name: 'Fern Wick', avatar: 'a1b2c3' };
const game = {
    type: 0,
    name: 'Moss Garden',
    details: 'Tending beds',
    state: 'Chapter 2',
    application_id: '200000000000000002',
    timestamps: { start: NOW - 3723000 },
};
const song = {
    type: 2,
    name: 'Spotify',
    details: 'Low Tide',
    state: 'The Harbor Lights',
    assets: { large_image: 'spotify:ab67616d0000b273' },
    timestamps: { start: NOW - 95000 },
};
const custom = { type: 4, name: 'Custom Status', state: 'Repotting ferns' };
const presences: Record<string, LanyardPresence> = {
    playing: { discord_user: user, discord_status: 'online', activities: [custom, game] },
    listening: { discord_user: user, discord_status: 'dnd', activities: [song] },
    idle: { discord_user: { username: 'fernwick', avatar: 'a1b2c3' }, discord_status: 'idle', activities: [] },
    offline: { discord_user: user, discord_status: 'offline', activities: [] },
};

/** The block's markup, as its render and updates leave it. */
const old = {
    block: (inner: string, hidden = false) =>
        `<div class="discord-status-container${hidden ? ' hide-profile' : ''}">${inner}</div><div class="discord-tooltip"></div>`,
    connection: (connected: boolean) => `<div class="connection-status${connected ? '' : ' disconnected'}"></div>`,
    loading:
        '<div class="discord-status-wrapper"><div class="discord-avatar">' +
        '<div class="loading-placeholder" style="width:clamp(32px, 12vw, 48px); height:clamp(32px, 12vw, 48px); border-radius:50%;"></div>' +
        '<div class="loading-placeholder status-indicator" style="width:clamp(12px, 4vw, 16px); height:clamp(12px, 4vw, 16px); border-radius:50%;"></div></div>' +
        '<div class="discord-info"><div class="discord-username loading-placeholder" style="width:60%; height:clamp(14px, 4vw, 16px); border-radius:4px;"></div>' +
        '<div class="discord-status-text loading-placeholder" style="width:40%; height:clamp(11px, 3.2vw, 13px); border-radius:4px; margin-top:4px;"></div></div></div>',
    profile: (name: string, alt: string, status: string, color: string, customStatus?: string) =>
        '<div class="discord-status-wrapper"><div class="discord-avatar">' +
        `<img src="https://cdn.discordapp.com/avatars/100000000000000001/a1b2c3.png?size=128" alt="${alt}"></img><div class="status-indicator" style="background-color: ${color}"></div></div>` +
        `<div class="discord-info"><div class="discord-username">${name}</div><div class="discord-status-text">${status}</div>${customStatus ? `<div class="custom-status">${customStatus}</div>` : ''}</div></div>`,
    card: (
        key: string,
        title: string,
        subtitle: string,
        artwork: { src: string; loaded: boolean } | null,
        timer?: string,
    ) =>
        `<div class="discord-activity-card" data-key="${key}"><div class="activity-artwork${artwork?.loaded ? ' has-image' : ''}">` +
        (artwork
            ? `<img src="${artwork.src}" alt="${title} artwork"${artwork.loaded ? ' class="loaded"' : ''}></img>`
            : '') +
        '</div>' +
        `<div class="activity-info"><div class="activity-title">${title}</div><div class="activity-subtitle">${subtitle}</div></div>` +
        `<div class="activity-controls">${timer ? `<div class="activity-timer">${timer}</div>` : ''}</div></div>`,
    error: (message: string) =>
        '<div class="discord-error" style="color: var(--text-error); padding: 16px; text-align: center; background: var(--background-secondary); ' +
        `border: 1px solid var(--background-modifier-border); border-radius: 12px;">❌ ${message}</div>`,
};
const fern = (status: string, color: string, customStatus?: string) =>
    old.profile('Fern Wick', "fernwick's avatar", status, color, customStatus);
const gameIcon = 'https://cdn.discordapp.com/app-icons/200000000000000002/f00d.png';
const songArt = 'https://i.scdn.co/image/ab67616d0000b273';

const sources = ['discord.component', 'discord.css'].map(file => ({
    path: `discord/${file}`,
    text: readFileSync(`recipes/discord/${file}`, 'utf8'),
}));

/** A note's block of markup over the discord package, the clock at `now` until the test moves it. */
function discord(markup: string, now = NOW) {
    const registry = new Registry(),
        store = new ResourceStore(),
        owner = new Lifetime(),
        clock = new Cell(now);
    builtins(registry);
    installPackage(registry, { namespace: 'discord', sources, ...recipe({ app: {} as any }) }, (source, namespace) =>
        source.path.endsWith('.css') ? () => {} : registry.install(source, namespace),
    );
    registry.resources.set('obsidian/clock', {
        key: input => String(input.interval),
        open: (input: { interval: number }, sink, lifetime) => {
            assert.equal(input.interval, 1000);
            clock.read.open(undefined, sink, lifetime);
        },
    } as Resource<{ interval: number }, number>);
    const { el } = mountBlock(
        { registry, store, owner, properties: { key: () => '', open: () => assert.fail('no properties') } },
        { path: 'Status.md', text: markup },
    );
    const tagged = (name: string) => el.elements().filter(node => node.localName === name);
    return {
        el,
        clock,
        tagged,
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}
const call = '<discord:status userId="100000000000000001"/>';

/** Answers the icon read for the game's application, counting the reads. */
function icons() {
    const asked: string[] = [];
    requests.answer = async request => {
        asked.push(request.url);
        return { json: { icon: 'f00d' } };
    };
    return asked;
}

(async () => {
    await test('the presence resource connects at once, subscribes on hello and heartbeats at the interval hello names', () =>
        withTimers(timers => {
            const { answers, last, lifetime } = opened();
            const socket = latest();
            assert.equal(socket.url, SOCKET_URL);
            assert.deepEqual(answers, [{ connected: false, profile: null, activities: [], problem: null }]);
            socket.hello(30000);
            assert.deepEqual(socket.sent, [{ op: 2, d: { subscribe_to_id: '100000000000000001' } }]);
            assert.equal(last().connected, true);
            timers.advance(29999);
            assert.equal(socket.sent.length, 1);
            timers.advance(1);
            timers.advance(30000);
            assert.deepEqual(socket.sent.slice(1), [{ op: 3 }, { op: 3 }]);
            lifetime.dispose();
        }));

    await test('the presence is plain data: the profile, its custom status, and a card per activity with its artwork or the application whose icon stands in', () =>
        withTimers(() => {
            const { last, lifetime } = opened();
            latest().hello();
            latest().serve(presences.playing);
            assert.deepEqual(last(), {
                connected: true,
                problem: null,
                profile: {
                    name: 'Fern Wick',
                    avatar: 'https://cdn.discordapp.com/avatars/100000000000000001/a1b2c3.png?size=128',
                    alt: "fernwick's avatar",
                    status: 'Online',
                    color: '#23a55a',
                    custom: 'Repotting ferns',
                },
                activities: [
                    {
                        key: '0-Moss Garden',
                        name: 'Moss Garden',
                        subtitle: 'Playing • Tending beds • Chapter 2',
                        artwork: null,
                        application: '200000000000000002',
                        start: NOW - 3723000,
                    },
                ],
            });
            latest().serve(
                {
                    ...presences.listening,
                    activities: [
                        song,
                        {
                            type: 3,
                            name: 'Tide charts',
                            assets: { large_image: 'mp:external/abc/https/example.org/tide.png' },
                        },
                        { type: 7, name: 'Pottery', application_id: '3', assets: { large_image: 'kiln' } },
                    ],
                },
                'PRESENCE_UPDATE',
            );
            assert.deepEqual(last().profile?.color, '#f23f43');
            assert.deepEqual(
                last().activities.map(a => [a.subtitle, a.artwork, a.application]),
                [
                    ['Listening to • Low Tide • The Harbor Lights', songArt, null],
                    ['Watching', 'https://media.discordapp.net/external/abc/https/example.org/tide.png', null],
                    ['Custom', 'https://cdn.discordapp.com/app-assets/3/kiln.png', null],
                ],
            );
            latest().serve(
                {
                    discord_user: user,
                    discord_status: 'offline',
                    activities: [
                        { type: 0, name: 'Twice', state: 'first' },
                        { type: 0, name: 'Twice', state: 'second' },
                    ],
                },
                'PRESENCE_UPDATE',
            );
            assert.deepEqual(
                [last().profile?.color, last().activities.map(a => a.subtitle)],
                ['#80848e', ['Playing • second']],
            );
            lifetime.dispose();
        }));

    await test('a dropped socket shows the last presence disconnected and connects again 5 seconds later; a clean close or a refused id does not', () =>
        withTimers(timers => {
            const { last, lifetime } = opened();
            latest().hello();
            latest().serve(presences.idle);
            latest().drop(1006);
            assert.deepEqual(
                [last().connected, last().profile?.status, FakeSocket.made.length, timers.count()],
                [false, 'Idle', FakeSocket.made.length, 1],
            );
            const before = FakeSocket.made.length;
            timers.advance(4999);
            assert.equal(FakeSocket.made.length, before);
            timers.advance(1);
            assert.equal(FakeSocket.made.length, before + 1);
            latest().hello();
            assert.deepEqual([last().connected, last().profile?.status], [true, 'Idle']);
            latest().fail();
            assert.deepEqual([latest().closedBy, last().connected, timers.count()], ['client', false, 1]);
            timers.advance(5000);
            latest().drop(1000);
            timers.advance(60000);
            assert.equal(FakeSocket.made.length, before + 2);
            lifetime.dispose();
            const refused = opened('999');
            latest().drop(4004);
            timers.advance(60000);
            assert.deepEqual(
                [refused.last().problem, FakeSocket.made.length],
                ['Invalid user ID or request format. Make sure the user ID is correct.', before + 3],
            );
            refused.lifetime.dispose();
        }));

    await test('an id Lanyard does not know is a problem until a presence comes', () =>
        withTimers(() => {
            const { last, lifetime } = opened();
            latest().hello();
            latest().receive({ op: 0, t: 'INIT_STATE', d: {} });
            assert.equal(
                last().problem,
                'User not found. Make sure the user ID is correct and the user is in the Lanyard Discord server (https://discord.gg/lanyard).',
            );
            latest().serve(presences.offline, 'PRESENCE_UPDATE');
            assert.deepEqual([last().problem, last().profile?.status], [null, 'Offline']);
            lifetime.dispose();
        }));

    await test('the presence closes with its holder: the socket closes, and no heartbeat or reconnect is left', () =>
        withTimers(timers => {
            const { answers, lifetime } = opened();
            const socket = latest();
            socket.hello();
            socket.drop(1006);
            const count = FakeSocket.made.length;
            timers.advance(5000);
            latest().hello();
            assert.equal(timers.count(), 1);
            const seen = answers.length;
            lifetime.dispose();
            assert.deepEqual([latest().closedBy, timers.count(), answers.length], ['client', 0, seen]);
            timers.advance(120000);
            assert.equal(FakeSocket.made.length, count + 1);
            const store = new ResourceStore(),
                lease = store.acquire(presence, { userId: '5' }),
                again = store.acquire(presence, { userId: '5' });
            assert.equal(FakeSocket.made.length, count + 2);
            lease.release();
            assert.equal(latest().closedBy, undefined);
            again.release();
            assert.equal(latest().closedBy, 'client');
            store.dispose();
        }));

    await test('the icon read asks Discord for the application and answers its icon address, or null when it has none or the read fails', async () => {
        const icon = recipe({ app: {} as any }).resources!.icon as Resource<{ application: string }, string | null>;
        const read = async (answer: typeof requests.answer) => {
            requests.answer = answer;
            const store = new ResourceStore(),
                lease = store.acquire(icon, { application: '200000000000000002' });
            await settle();
            const snapshot = lease.snapshot as Snapshot<string | null>;
            lease.release();
            store.dispose();
            return snapshot.status === 'ready' ? snapshot.value : snapshot.status;
        };
        const asked: string[] = [];
        assert.equal(
            await read(async request => {
                asked.push(request.url);
                return { json: { icon: 'f00d' } };
            }),
            gameIcon,
        );
        assert.deepEqual(asked, ['https://discord.com/api/v10/applications/200000000000000002/rpc']);
        assert.equal(await read(async () => ({ json: { id: '200000000000000002' } })), null);
        assert.equal(
            await read(async () => {
                throw new Error('Request failed, status 404');
            }),
            null,
        );
        assert.equal(
            await read(async () => ({
                get json(): unknown {
                    throw new SyntaxError('Unexpected token');
                },
            })),
            null,
        );
    });

    await test('a block shows its loading markup and position until Lanyard answers, then each fixture state', async () => {
        const asked = icons();
        const block = discord(call);
        await settle();
        assert.equal(block.el.innerHTML, old.block(old.connection(false) + old.loading));
        assert.equal(block.el.style.getPropertyValue('position'), 'relative');
        latest().hello();
        await settle();
        assert.equal(block.el.innerHTML, old.block(old.connection(true) + old.loading));
        latest().serve(presences.playing);
        await settle();
        assert.equal(
            block.el.innerHTML,
            old.block(
                fern('Online', '#23a55a', 'Repotting ferns') +
                    old.card(
                        '0-Moss Garden',
                        'Moss Garden',
                        'Playing • Tending beds • Chapter 2',
                        { src: gameIcon, loaded: false },
                        '1:02:03',
                    ) +
                    old.connection(true),
            ),
        );
        assert.deepEqual(asked, ['https://discord.com/api/v10/applications/200000000000000002/rpc']);
        block.tagged('img')[1].dispatch('load');
        await settle();
        assert.equal(
            block.el.innerHTML,
            old.block(
                fern('Online', '#23a55a', 'Repotting ferns') +
                    old.card(
                        '0-Moss Garden',
                        'Moss Garden',
                        'Playing • Tending beds • Chapter 2',
                        { src: gameIcon, loaded: true },
                        '1:02:03',
                    ) +
                    old.connection(true),
            ),
        );
        latest().serve(presences.listening, 'PRESENCE_UPDATE');
        await settle();
        assert.equal(
            block.el.innerHTML,
            old.block(
                fern('Do Not Disturb', '#f23f43') +
                    old.card(
                        '2-Spotify',
                        'Spotify',
                        'Listening to • Low Tide • The Harbor Lights',
                        { src: songArt, loaded: false },
                        '1:35',
                    ) +
                    old.connection(true),
            ),
        );
        latest().serve(presences.idle, 'PRESENCE_UPDATE');
        await settle();
        assert.equal(
            block.el.innerHTML,
            old.block(old.profile('fernwick', "fernwick's avatar", 'Idle', '#f0b232') + old.connection(true)),
        );
        latest().serve(presences.offline, 'PRESENCE_UPDATE');
        latest().drop(1006);
        await settle();
        assert.equal(block.el.innerHTML, old.block(fern('Offline', '#80848e') + old.connection(false)));
        block.dispose();
        assert.equal(block.el.innerHTML, '');
    });

    await test('hideProfile marks the container, showActivity off leaves the cards out, and a problem stands alone in the container', async () => {
        icons();
        const hidden = discord('<discord:status userId="100000000000000001" hideProfile={true} showActivity={false}/>');
        await settle();
        latest().hello();
        latest().serve(presences.playing);
        await settle();
        assert.equal(
            hidden.el.innerHTML,
            old.block(fern('Online', '#23a55a', 'Repotting ferns') + old.connection(true), true),
        );
        latest().drop(4006);
        await settle();
        assert.equal(
            hidden.el.innerHTML,
            old.block(old.error('Invalid user ID or request format. Make sure the user ID is correct.'), true),
        );
        hidden.dispose();
    });

    await test('the elapsed time ticks with the clock, as m:ss and from an hour on as h:mm:ss', async () => {
        icons();
        const block = discord(call, NOW);
        await settle();
        latest().hello();
        latest().serve({ ...presences.listening, activities: [{ ...song, timestamps: { start: NOW - 3599000 } }] });
        await settle();
        const timer = () =>
            block.el.elements().find(node => node.getAttribute('class') === 'activity-timer')!.innerHTML;
        assert.equal(timer(), '59:59');
        block.clock.set(NOW + 1000);
        await settle();
        assert.equal(timer(), '1:00:00');
        block.clock.set(NOW + 1000 + 36000000);
        await settle();
        assert.equal(timer(), '11:00:00');
        block.dispose();
    });
})().catch(error => {
    console.error(error);
    process.exit(1);
});
