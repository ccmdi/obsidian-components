import { test } from 'node:test';
import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import type { RequestUrlParam, RequestUrlResponse } from 'obsidian';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore } from '../src/markup/kernel/resources';
import { installPackage } from '../src/markup/package';
import { Registry } from '../src/markup/view/registry';
import { obsidianPackage } from '../src/markup/adapters/obsidian/capabilities';
import { remote, Remote } from '../recipes/remote';
import { github } from '../recipes/github/index';
import { builtins } from './builtins';
import { blockElement, iconElement } from './dom';
import { mountBlock } from './mount';
import { untrusted } from './scripts';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const settle = async () => {
    for (let i = 0; i < 12; i++) await wait(0);
};
const MINUTE = 60 * 1000;

const response = (status: number, json: unknown): RequestUrlResponse => ({
    status,
    headers: {},
    arrayBuffer: new ArrayBuffer(0),
    json,
    text: typeof json === 'string' ? json : JSON.stringify(json),
});
/** A network that answers each URL from a table, and records every request it is sent. */
function network(answers: Record<string, () => RequestUrlResponse | Promise<RequestUrlResponse>>) {
    const sent: RequestUrlParam[] = [];
    const send = async (request: RequestUrlParam) => {
        sent.push(request);
        const answer = answers[request.url];
        if (!answer) throw new Error(`net::ERR_NAME_NOT_RESOLVED ${request.url}`);
        return answer();
    };
    return { sent, send, urls: () => sent.map(request => request.url) };
}

const logo = 'https://cdn.simpleicons.org/github';
const graphql = 'https://api.github.com/graphql';
const inboxAll = 'https://api.github.com/notifications?all=true&per_page=50';
const inboxUnread = 'https://api.github.com/notifications?per_page=50';

const counts = [7, 0, 1, 5, 20, 30, 3, 10];
const calendar = (login = 'octo-fern') => ({
    data: {
        viewer: {
            login,
            contributionsCollection: {
                contributionCalendar: {
                    weeks: [
                        { contributionDays: [{ date: '2031-03-02', contributionCount: counts[0] }] },
                        {
                            contributionDays: counts
                                .slice(1)
                                .map((count, at) => ({ date: `2031-03-0${at + 3}`, contributionCount: count })),
                        },
                    ],
                },
            },
        },
    },
});
const labels = ['Mon, Mar 3', 'Tue, Mar 4', 'Wed, Mar 5', 'Thu, Mar 6', 'Fri, Mar 7', 'Sat, Mar 8', 'Sun, Mar 9'];

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();
const notifications = () => [
    {
        id: '1',
        unread: true,
        reason: 'review_requested',
        updated_at: minutesAgo(5),
        subject: {
            title: 'Add a trellis',
            url: 'https://api.github.com/repos/acme/garden/pulls/12',
            type: 'PullRequest',
        },
        repository: { full_name: 'acme/garden', html_url: 'https://github.com/acme/garden' },
    },
    {
        id: '2',
        unread: false,
        reason: 'ci_activity',
        updated_at: minutesAgo(3 * 60),
        subject: { title: 'Ci run failed', url: null, type: 'CheckRun' },
        repository: { full_name: 'acme/pond', html_url: 'https://github.com/acme/pond' },
    },
    {
        id: '3',
        unread: true,
        reason: 'mention',
        updated_at: minutesAgo(3 * 24 * 60),
        subject: { title: 'Leaky hose', url: 'https://api.github.com/repos/acme/garden/issues/4', type: 'Issue' },
        repository: { full_name: 'acme/garden', html_url: 'https://github.com/acme/garden' },
    },
    {
        id: '4',
        unread: false,
        reason: 'subscribed',
        updated_at: minutesAgo(20 * 24 * 60),
        subject: { title: 'v2.0', url: 'https://api.github.com/repos/acme/pond/releases/9', type: 'Release' },
        repository: { full_name: 'acme/pond', html_url: 'https://github.com/acme/pond' },
    },
];
const svg = '<svg role="img" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';

const githubSources = ['github.component', 'notifications.css', 'stats.css'].map(file => ({
    path: `github/${file}`,
    text: readFileSync(`recipes/github/${file}`, 'utf8'),
}));

/** A note's block of markup over the github package, mounted as the plugin mounts one, with a DOMParser that knows an svg document from anything else. */
function block(markup: string, send: (request: RequestUrlParam) => Promise<RequestUrlResponse>) {
    const registry = new Registry(),
        store = new ResourceStore(),
        owner = new Lifetime(),
        opened: string[] = [];
    builtins(registry);
    installPackage(registry, { namespace: 'github', sources: githubSources, ...github(send) }, (source, namespace) =>
        source.path.endsWith('.css') ? () => {} : registry.install(source, namespace),
    );
    installPackage(
        registry,
        {
            namespace: 'obsidian',
            sources: [],
            elements: {
                icon: iconElement(undefined, 'svg-icon lucide-'),
            },
            commands: {
                openExternal: ({ url }) => {
                    opened.push(String(url));
                },
            },
        },
        () => () => {},
    );
    const { el, doc } = blockElement();
    (doc.defaultView as any).DOMParser = class {
        parseFromString(text: string) {
            const root = text.startsWith('<svg')
                ? doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
                : doc.createElement('parsererror');
            return { querySelector: (selector: string) => (root.localName === selector ? root : null) };
        }
    };
    mountBlock(
        { registry, store, owner, properties: { key: () => '', open: () => {} } },
        { path: 'Desk.md', text: markup },
        'Desk.md',
        { el, doc },
    );
    const withClass = (name: string) =>
        el.elements().filter(node => (node.getAttribute('class') ?? '').split(' ').includes(name));
    return {
        el,
        doc,
        opened,
        withClass,
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}

/** The github stats markup: the logo linking to the profile, then a square per day of the last seven. */
const icon = (cls = '') =>
    `<div${cls ? ` class="${cls}"` : ''} style="display: flex; align-items: center; justify-content: center"><svg style="width: 100%; height: 100%; fill: var(--text-accent)"></svg></div>`;
const square = (count: number, label: string) =>
    `<div class="day-square" style="background-color: var(--text-accent); opacity: ${count === 0 ? 0.1 : Math.min(0.2 + (count / 20) * 0.8, 1)};" data-tooltip="${count} contributions on ${label}"></div>`;
const streakHtml = (login: string, days = counts.slice(1)) =>
    `<div class="github-streak-container"><div class="github-streak-wrapper"><div class="github-icon"><a href="https://github.com/${login}">${icon()}</a></div>` +
    `<div class="github-streak">${days.map((count, at) => square(count, labels[at])).join('')}</div></div></div>`;
const streakLoading =
    '<div class="github-streak-container"><div class="github-streak-wrapper"><div class="github-icon"><div class="loading-placeholder" style="width:100%; aspect-ratio:1;"></div></div>' +
    `<div class="github-streak">${'<div class="day-square loading-placeholder" style="aspect-ratio:1;"></div>'.repeat(7)}</div></div></div>`;

/** The github notifications markup: a header with the logo, the link and the unread badge, then the list. */
const inboxHtml = (badge: string, list: string, refresh = '') =>
    `<div class="github-notifications-container"><div class="github-notifications-header"><div class="github-notifications-title">${icon('github-notifications-icon')}` +
    `<a href="https://github.com/notifications" target="_blank" style="color: inherit; text-decoration: none;">Notifications</a>${badge}</div>${refresh}</div><div class="github-notifications-list">${list}</div></div>`;
const badge = (count: number) =>
    count
        ? `<span class="c-pill accent github-notifications-count">${count}</span>`
        : '<span class="c-pill accent github-notifications-count" style="display: none"></span>';
const skeletons = `<div class="github-notifications-loading">${'<div class="github-notification-skeleton"></div>'.repeat(3)}</div>`;
const item = (unread: boolean, icon: string, title: string, reason: string, time: string) =>
    `<div class="github-notification-item${unread ? ' github-notification-unread' : ''}"><div class="github-notification-header">` +
    `<span class="github-notification-type-icon"><svg class="svg-icon lucide-${icon}"></svg></span><span class="github-notification-title">${title}</span></div>` +
    `<div class="github-notification-meta"><span class="github-notification-reason">${reason}</span><span class="github-notification-time">${time}</span></div></div>`;
const repo = (name: string, unread: number, items: string) =>
    `<div class="github-notifications-repo-group"><div class="github-notifications-repo-header"><span>${name}</span>` +
    `${unread ? `<span class="c-pill accent github-notifications-repo-count">${unread}</span>` : ''}</div>${items}</div>`;
const garden = item(true, 'git-pull-request', 'Add a trellis', 'Review Requested', '5m ago'),
    checks = item(false, 'bell', 'CI run failed', 'ci activity', '3h ago');
const hose = item(true, 'circle-dot', 'Leaky hose', 'Mentioned', '3d ago'),
    release = item(false, 'tag', 'v2.0', 'Subscribed', '2w ago');

async function main() {
    await test('a remote read sends its request with its headers, every response whatever its status, and reads the response into its value', async () => {
        const net = network({ 'https://example.test/a': () => response(404, { message: 'Not Found' }) }),
            store = new ResourceStore();
        const read = remote(
            net.send,
            ({ id }: { id: string }) => ({
                url: `https://example.test/${id}`,
                headers: { Authorization: 'Bearer invented' },
            }),
            answer => answer.status,
            MINUTE,
        );
        const lease = store.acquire(read, { id: 'a' });
        assert.equal(lease.snapshot.status, 'pending');
        await settle();
        assert.deepEqual(net.sent, [
            { url: 'https://example.test/a', headers: { Authorization: 'Bearer invented' }, throw: false },
        ]);
        assert.deepEqual(lease.snapshot.status === 'ready' && lease.snapshot.value, { value: 404 });
        lease.release();
        store.dispose();
    });

    await test('a remote read asks again on its interval while held, once for every holder of one input, and stops when its last holder lets go', async () => {
        let count = 0;
        const net = network({ 'https://example.test/n': () => response(200, ++count) }),
            store = new ResourceStore();
        const read = remote(
            net.send,
            () => ({ url: 'https://example.test/n' }),
            answer => answer.json as number,
            30,
        );
        const [first, second] = [store.acquire(read, {}), store.acquire(read, {})];
        await wait(100);
        const asked = net.sent.length,
            value = first.snapshot.status === 'ready' ? (first.snapshot.value as Remote<number>).value : undefined;
        assert.ok(asked >= 3 && asked <= 5, `asked ${asked} times`);
        assert.equal(value, asked);
        first.release();
        await wait(70);
        assert.ok(net.sent.length > asked, 'still held by the second holder');
        second.release();
        const stopped = net.sent.length;
        await wait(100);
        assert.equal(net.sent.length, stopped);
        store.dispose();
    });

    await test('a response that arrives after its holder let go is dropped and asks for nothing more', async () => {
        let answer!: (value: RequestUrlResponse) => void;
        const net = network({
                'https://example.test/slow': () =>
                    new Promise(resolve => {
                        answer = resolve;
                    }),
            }),
            store = new ResourceStore();
        const lease = store.acquire(
            remote(
                net.send,
                () => ({ url: 'https://example.test/slow' }),
                response => response.json,
                10,
            ),
            {},
        );
        await settle();
        lease.release();
        answer(response(200, 'late'));
        await wait(50);
        assert.equal(net.sent.length, 1);
        store.dispose();
    });

    await test('a failed request answers its message, beside the value before it once there is one', async () => {
        let up = false;
        const net = network({
                'https://example.test/flaky': () => {
                    if (!up) throw new Error('net::ERR_INTERNET_DISCONNECTED');
                    return response(200, 'fresh');
                },
            }),
            store = new ResourceStore();
        const lease = store.acquire(
            remote(
                net.send,
                () => ({ url: 'https://example.test/flaky' }),
                response => response.json as string,
                20,
            ),
            {},
        );
        const value = () => (lease.snapshot.status === 'ready' ? lease.snapshot.value : lease.snapshot.status);
        await settle();
        assert.deepEqual(value(), { error: 'net::ERR_INTERNET_DISCONNECTED' });
        up = true;
        await wait(40);
        assert.deepEqual(value(), { value: 'fresh' });
        up = false;
        await wait(40);
        assert.deepEqual(value(), { value: 'fresh', error: 'net::ERR_INTERNET_DISCONNECTED' });
        lease.release();
        store.dispose();
    });

    await test('github stats shows a skeleton, then the logo linking to the profile and a square per day of the last week with its opacity and tooltip', async () => {
        let answer!: () => void;
        const net = network({
            [graphql]: () =>
                new Promise(resolve => {
                    answer = () => resolve(response(200, calendar()));
                }),
            [logo]: () => response(200, svg),
        });
        const stats = block('<github:stats GITHUB_TOKEN="invented-token"/>', net.send);
        await settle();
        assert.equal(stats.el.innerHTML, streakLoading);
        assert.equal(stats.el.style.getPropertyValue('position'), 'relative');
        assert.deepEqual(net.sent[0], {
            url: graphql,
            method: 'POST',
            contentType: 'application/json',
            headers: { Authorization: 'Bearer invented-token' },
            throw: false,
            body: JSON.stringify({
                query: '{ viewer { login, contributionsCollection { contributionCalendar { weeks { contributionDays { date, contributionCount } } } } } }',
            }),
        });
        answer();
        await settle();
        assert.equal(stats.el.innerHTML, streakHtml('octo-fern'));
        assert.deepEqual(net.urls(), [graphql, logo]);
        stats.dispose();
    });

    await test('github stats shows a failure: its key, then the message reading the response threw', async () => {
        const net = network({
            [graphql]: () => response(401, { message: 'Bad credentials' }),
            [logo]: () => response(200, svg),
        });
        const stats = block('<github:stats GITHUB_TOKEN="expired"/>', net.send);
        await settle();
        assert.equal(
            stats.el.innerHTML,
            '<pre class="component-error">[github-stats] Error:\nCannot read properties of undefined (reading \'viewer\')</pre>',
        );
        stats.dispose();
    });

    await test('hovering a day square shows its tooltip on the body, and leaving it takes the tooltip away', async () => {
        const net = network({ [graphql]: () => response(200, calendar()), [logo]: () => response(200, svg) });
        const stats = block('<github:stats GITHUB_TOKEN="invented-token"/>', net.send);
        await settle();
        const squares = stats.withClass('day-square');
        squares[2].dispatch('mouseenter');
        await settle();
        const shown = stats.doc.body.elements().filter(node => node.getAttribute('class') === 'github-tooltip');
        assert.equal(shown.length, 1);
        assert.equal(shown[0].innerHTML, '5 contributions on Wed, Mar 5');
        assert.ok(shown[0].style.getPropertyValue('left') && shown[0].style.getPropertyValue('top'));
        assert.equal(stats.el.innerHTML, streakHtml('octo-fern'));
        squares[2].dispatch('mouseleave');
        await wait(10);
        await settle();
        assert.equal(stats.doc.body.innerHTML, '');
        stats.dispose();
    });

    await test('github stats asks again every thirty minutes while it is shown, and nothing after it goes', async () => {
        const net = network({
            [graphql]: () => response(200, calendar('octo-fern')),
            [logo]: () => response(200, svg),
        });
        const timers: number[] = [],
            realTimeout = global.setTimeout;
        (global as any).setTimeout = (run: () => void, ms: number) => {
            timers.push(ms);
            return realTimeout(run, ms === 30 * MINUTE ? 20 : ms);
        };
        try {
            const stats = block('<github:stats GITHUB_TOKEN="invented-token"/>', net.send);
            await wait(30);
            assert.ok(timers.includes(30 * MINUTE));
            assert.ok(net.urls().filter(url => url === graphql).length >= 2);
            stats.dispose();
            const after = net.sent.length;
            await wait(60);
            assert.equal(net.sent.length, after);
        } finally {
            (global as any).setTimeout = realTimeout;
        }
    });

    await test('github notifications shows a skeleton, then its inbox grouped by repository with the unread counts, capped at its limit', async () => {
        let answer!: () => void;
        const net = network({
            [inboxAll]: () =>
                new Promise(resolve => {
                    answer = () => resolve(response(200, notifications()));
                }),
            [logo]: () => response(200, svg),
        });
        const inbox = block('<github:notifications GITHUB_TOKEN="invented-token"/>', net.send);
        await settle();
        assert.equal(inbox.el.innerHTML, inboxHtml(badge(0), skeletons));
        assert.deepEqual(net.sent[0], {
            url: inboxAll,
            headers: { Authorization: 'Bearer invented-token', Accept: 'application/vnd.github.v3+json' },
            throw: false,
        });
        answer();
        await settle();
        assert.equal(
            inbox.el.innerHTML,
            inboxHtml(badge(2), repo('acme/garden', 2, garden + hose) + repo('acme/pond', 0, checks + release)),
        );
        inbox.dispose();
        const capped = block(
            '<github:notifications GITHUB_TOKEN="invented-token" limit={2} showRead={false}/>',
            network({ [inboxUnread]: () => response(200, notifications()), [logo]: () => response(200, svg) }).send,
        );
        await settle();
        assert.equal(
            capped.el.innerHTML,
            inboxHtml(badge(2), repo('acme/garden', 1, garden) + repo('acme/pond', 0, checks)),
        );
        capped.dispose();
    });

    await test('github notifications shows an empty inbox as caught up, and a failed request in its list with the badge as it was', async () => {
        let status = 200,
            body: unknown = [];
        const net = network({ [inboxAll]: () => response(status, body), [logo]: () => response(200, svg) });
        const timers: number[] = [],
            realTimeout = global.setTimeout;
        (global as any).setTimeout = (run: () => void, ms: number) => {
            timers.push(ms);
            return realTimeout(run, ms === 5 * MINUTE ? 20 : ms);
        };
        try {
            const inbox = block('<github:notifications GITHUB_TOKEN="invented-token"/>', net.send);
            await settle();
            assert.equal(
                inbox.el.innerHTML,
                inboxHtml(badge(0), '<div class="github-notifications-empty"><div>All caught up!</div></div>'),
            );
            assert.ok(timers.includes(5 * MINUTE));
            body = notifications();
            await wait(30);
            assert.equal(
                inbox.el.innerHTML,
                inboxHtml(badge(2), repo('acme/garden', 2, garden + hose) + repo('acme/pond', 0, checks + release)),
            );
            status = 401;
            body = { message: 'Bad credentials' };
            await wait(30);
            assert.equal(
                inbox.el.innerHTML,
                inboxHtml(badge(2), '<div class="github-notifications-error">Error: GitHub API error: 401</div>'),
            );
            inbox.dispose();
        } finally {
            (global as any).setTimeout = realTimeout;
        }
    });

    await test('clicking a notification opens its pull request, issue or repository page outside Obsidian', async () => {
        const net = network({ [inboxAll]: () => response(200, notifications()), [logo]: () => response(200, svg) });
        const inbox = block('<github:notifications GITHUB_TOKEN="invented-token"/>', net.send);
        await settle();
        for (const row of inbox.withClass('github-notification-item')) row.dispatch('click');
        await settle();
        assert.deepEqual(inbox.opened, [
            'https://github.com/acme/garden/pull/12',
            'https://github.com/acme/garden/issues/4',
            'https://github.com/acme/pond',
            'https://github.com/acme/pond',
        ]);
        inbox.dispose();
    });

    await test('the refresh button asks again, showing the skeleton until the answer arrives', async () => {
        let answer: (() => void) | undefined;
        const net = network({
            [inboxAll]: () =>
                answer
                    ? new Promise(resolve => {
                          answer = () => resolve(response(200, notifications().slice(0, 1)));
                      })
                    : response(200, notifications()),
            [logo]: () => response(200, svg),
        });
        const inbox = block('<github:notifications GITHUB_TOKEN="invented-token" showRefreshButton={true}/>', net.send);
        await settle();
        const refresh = '<button class="github-notifications-refresh">↻</button>';
        assert.equal(
            inbox.el.innerHTML,
            inboxHtml(
                badge(2),
                repo('acme/garden', 2, garden + hose) + repo('acme/pond', 0, checks + release),
                refresh,
            ),
        );
        answer = () => {};
        inbox.withClass('github-notifications-refresh')[0].dispatch('click');
        await settle();
        assert.equal(inbox.el.innerHTML, inboxHtml(badge(2), skeletons, refresh));
        answer();
        await settle();
        assert.equal(inbox.el.innerHTML, inboxHtml(badge(1), repo('acme/garden', 1, garden), refresh));
        assert.equal(net.urls().filter(url => url === inboxAll).length, 2);
        inbox.dispose();
    });

    await test('the Obsidian package opens a web address in the system browser and refuses anything else', async () => {
        const commands = obsidianPackage({} as any, { key: () => '', open: () => {} }, untrusted).commands!,
            context = { event: {} },
            opened: unknown[][] = [];
        const global = globalThis as any,
            before = global.window;
        global.window = { open: (...args: unknown[]) => opened.push(args) };
        try {
            await commands.openExternal({ url: 'https://github.com/acme/garden/pull/12' }, context);
            assert.deepEqual(opened, [['https://github.com/acme/garden/pull/12', '_blank']]);
            for (const url of ['javascript:alert(1)', 'Notes/Pond.md', 3])
                assert.throws(() => commands.openExternal({ url }, context), /openExternal requires a web address/);
        } finally {
            global.window = before;
        }
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
