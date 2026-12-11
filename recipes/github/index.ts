import { requestUrl, RequestUrlResponse } from 'obsidian';
import type { Capabilities } from '../../src/markup/package';
import type { NodeDriver } from '../../src/markup/view/model';
import type { Recipe } from '../recipe';
import { remote, Send } from '../remote';

interface ContributionDay {
    date: string;
    contributionCount: number;
}
interface Notification {
    id: string;
    unread: boolean;
    reason: string;
    updated_at: string;
    subject: { title: string; url: string | null; type: string };
    repository: { full_name: string; html_url: string };
}

const MINUTE = 60 * 1000;
const TYPE_ICONS: Record<string, string> = {
    PullRequest: 'git-pull-request',
    Issue: 'circle-dot',
    Commit: 'git-commit',
    Release: 'tag',
    Discussion: 'message-circle',
    CheckSuite: 'check-circle',
    SecurityAdvisory: 'shield-alert',
};
const REASON_LABELS: Record<string, string> = {
    review_requested: 'Review Requested',
    assign: 'Assigned',
    author: 'You Created',
    comment: 'Comment',
    mention: 'Mentioned',
    team_mention: 'Team Mentioned',
    state_change: 'State Changed',
    subscribed: 'Subscribed',
};
const contributionsQuery =
    '{ viewer { login, contributionsCollection { contributionCalendar { weeks { contributionDays { date, contributionCount } } } } } }';

const authorized = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The viewer's login and the last seven days of their contribution calendar, each with the opacity and the tooltip its square shows. */
function streak(response: RequestUrlResponse) {
    const viewer = response.json.data.viewer;
    const days: ContributionDay[] = viewer.contributionsCollection.contributionCalendar.weeks.flatMap(
        (week: { contributionDays: ContributionDay[] }) => week.contributionDays,
    );
    return {
        login: viewer.login as string,
        days: days.slice(-7).map(({ date, contributionCount: count }) => {
            const [year, month, day] = date.split('-').map(Number);
            const formatted = new Date(year, month - 1, day).toLocaleString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
            });
            return {
                date,
                opacity: count === 0 ? 0.1 : Math.min(0.2 + (count / 20) * 0.8, 1),
                tooltip: `${count} contributions on ${formatted}`,
            };
        }),
    };
}

function ago(updated: string): string {
    const seconds = Math.floor((Date.now() - new Date(updated).getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return `${Math.floor(days / 7)}w ago`;
}

/** The page a notification opens: its pull request or issue, else its repository. */
function page(notification: Notification): string {
    const match = /repos\/([^/]+\/[^/]+)\/(pulls|issues)\/(\d+)/.exec(notification.subject.url ?? '');
    return match
        ? `https://github.com/${match[1]}/${match[2] === 'pulls' ? 'pull' : 'issues'}/${match[3]}`
        : notification.repository.html_url;
}

/** The inbox as its rows show it, in the order GitHub sends it, each row's age read when it arrived. */
function inbox(response: RequestUrlResponse) {
    if (response.status < 200 || response.status >= 300) throw new Error(`GitHub API error: ${response.status}`);
    return (response.json as Notification[]).map(notification => ({
        id: notification.id,
        unread: notification.unread,
        repository: notification.repository.full_name,
        icon: TYPE_ICONS[notification.subject.type] || 'bell',
        title: notification.subject.title.replace(/^Ci /, 'CI '),
        reason: REASON_LABELS[notification.reason] || notification.reason.replace(/_/g, ' '),
        time: ago(notification.updated_at),
        url: page(notification),
    }));
}

/** A Simple Icons logo, inlined once it arrives so CSS reaches it, filled with the accent colour. */
const brandIcon = (send: Send): NodeDriver => ({
    args: {
        name: { type: 'string', required: true, params: {} },
        class: { type: 'string', required: false, params: {} },
    },
    make({ name, class: cls }, _owner, doc) {
        const node = doc.createElement('div');
        for (const [property, value] of [
            ['display', 'flex'],
            ['align-items', 'center'],
            ['justify-content', 'center'],
        ])
            node.style.setProperty(property, value);
        if (cls) node.classList.add(String(cls));
        send({ url: `https://cdn.simpleicons.org/${name}`, throw: false })
            .then(response => {
                const parsed = new (doc.defaultView as Window & typeof globalThis).DOMParser().parseFromString(
                        response.text,
                        'image/svg+xml',
                    ),
                    svg = parsed.querySelector('svg');
                if (!svg || parsed.querySelector('parsererror')) return;
                for (const [property, value] of [
                    ['width', '100%'],
                    ['height', '100%'],
                    ['fill', 'var(--text-accent)'],
                ])
                    svg.style.setProperty(property, value);
                node.append(svg);
            })
            .catch(error => console.error(`Failed to load icon "${name}":`, error));
        return { node };
    },
});

export function github(send: Send): Capabilities {
    return {
        resources: {
            contributions: remote(
                send,
                ({ token }: { token: string }) => ({
                    url: 'https://api.github.com/graphql',
                    method: 'POST',
                    contentType: 'application/json',
                    headers: authorized(token),
                    body: JSON.stringify({ query: contributionsQuery }),
                }),
                streak,
                30 * MINUTE,
            ),
            notifications: remote(
                send,
                ({ token, all }: { token: string; all: boolean; asked: number }) => ({
                    url: all
                        ? 'https://api.github.com/notifications?all=true&per_page=50'
                        : 'https://api.github.com/notifications?per_page=50',
                    headers: { ...authorized(token), Accept: 'application/vnd.github.v3+json' },
                }),
                inbox,
                5 * MINUTE,
            ),
        },
        elements: { 'brand-icon': brandIcon(send) },
    };
}

const recipe: Recipe = () => github(requestUrl);
export default recipe;
