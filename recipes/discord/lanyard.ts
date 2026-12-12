import type { Resource } from '../../src/markup/kernel/resources';
import { same } from '../../src/markup/kernel/cell';

interface LanyardActivity {
    type: number;
    name: string;
    details?: string;
    state?: string;
    application_id?: string;
    assets?: { large_image?: string };
    timestamps?: { start?: number };
}
interface LanyardUser {
    username: string;
    display_name?: string;
    avatar: string | null;
}
/** A Lanyard presence as the socket sends it; one without a user answers an id Lanyard does not know. */
export interface LanyardPresence {
    discord_user?: LanyardUser;
    discord_status: string;
    activities: LanyardActivity[];
}

/** An activity as a card shows it; `application` names the app whose icon stands in when it has no artwork of its own. */
export interface Activity {
    key: string;
    name: string;
    subtitle: string;
    artwork: string | null;
    application: string | null;
    start: number | null;
}
export interface Profile {
    name: string;
    avatar: string;
    alt: string;
    status: string;
    color: string;
    custom: string | null;
}
/** What a block shows of one user: the socket's state, the profile once Lanyard sent one, and a problem that stands in for both. */
export interface Presence {
    connected: boolean;
    profile: Profile | null;
    activities: Activity[];
    problem: string | null;
}

export const SOCKET_URL = 'wss://api.lanyard.rest/socket';
const RECONNECT_MS = 5000;
const NOT_FOUND =
    'User not found. Make sure the user ID is correct and the user is in the Lanyard Discord server (https://discord.gg/lanyard).';
const INVALID = 'Invalid user ID or request format. Make sure the user ID is correct.';

const statuses: Record<string, Pick<Profile, 'status' | 'color'>> = {
    online: { status: 'Online', color: '#23a55a' },
    idle: { status: 'Idle', color: '#f0b232' },
    dnd: { status: 'Do Not Disturb', color: '#f23f43' },
    offline: { status: 'Offline', color: '#80848e' },
};
const kinds: Record<number, string> = {
    0: 'Playing',
    1: 'Streaming',
    2: 'Listening to',
    3: 'Watching',
    5: 'Competing in',
};

/** Lanyard's large image key as an address: Spotify art, a proxied external image, or an application asset. */
function artwork(activity: LanyardActivity): string | null {
    const image = activity.assets?.large_image;
    if (!image) return null;
    if (image.startsWith('spotify:')) return `https://i.scdn.co/image/${image.replace('spotify:', '')}`;
    if (image.startsWith('mp:external/'))
        return `https://media.discordapp.net/external/${image.replace('mp:external/', '')}`;
    return activity.application_id
        ? `https://cdn.discordapp.com/app-assets/${activity.application_id}/${image}.png`
        : null;
}

function card(activity: LanyardActivity): Activity {
    return {
        key: `${activity.type}-${activity.name}`,
        name: activity.name,
        subtitle: `${kinds[activity.type] ?? 'Custom'}${activity.details ? ` • ${activity.details}` : ''}${activity.state ? ` • ${activity.state}` : ''}`,
        artwork: artwork(activity),
        application: activity.assets?.large_image ? null : activity.application_id || null,
        start: activity.timestamps?.start || null,
    };
}

/** A presence's cards, one per activity key, the last of a key standing for it in its first place. */
function cards(activities: LanyardActivity[]): Activity[] {
    const byKey = new Map<string, Activity>();
    for (const activity of activities.filter(a => a.type !== 4))
        byKey.set(`${activity.type}-${activity.name}`, card(activity));
    return [...byKey.values()];
}

function shown(userId: string, user: LanyardUser, presence: LanyardPresence): Pick<Presence, 'profile' | 'activities'> {
    return {
        profile: {
            name: user.display_name || user.username,
            avatar: `https://cdn.discordapp.com/avatars/${userId}/${user.avatar}.png?size=128`,
            alt: `${user.username}'s avatar`,
            ...(statuses[presence.discord_status] ?? statuses.offline),
            custom: presence.activities.find(a => a.type === 4)?.state || null,
        },
        activities: cards(presence.activities),
    };
}

/**
 * One Lanyard socket per user while a block reads it: subscribe on hello, heartbeat at the interval hello names, and connect again
 * 5 seconds after a close that is neither clean nor a refusal of the user id. The last presence stays shown while it reconnects.
 */
export const presence: Resource<{ userId: string }, Presence> = {
    key: ({ userId }) => String(userId),
    equal: same,
    open({ userId }, sink, lifetime) {
        if (typeof userId !== 'string' || !userId) throw new Error('discord status requires a userId');
        let last: Presence = { connected: false, profile: null, activities: [], problem: null };
        sink.ready(last);
        let socket: WebSocket | undefined,
            heartbeat: ReturnType<typeof setInterval> | undefined,
            retry: ReturnType<typeof setTimeout> | undefined;
        const show = (change: Partial<Presence>) => sink.ready((last = { ...last, ...change }));
        const connect = () => {
            const ws = (socket = new WebSocket(SOCKET_URL));
            ws.onmessage = event => {
                if (lifetime.disposed) return;
                const message = JSON.parse(String(event.data));
                if (message.op === 1) {
                    ws.send(JSON.stringify({ op: 2, d: { subscribe_to_id: userId } }));
                    clearInterval(heartbeat);
                    heartbeat = setInterval(() => {
                        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ op: 3 }));
                    }, message.d.heartbeat_interval);
                    show({ connected: true });
                } else if (message.op === 0 && (message.t === 'INIT_STATE' || message.t === 'PRESENCE_UPDATE')) {
                    const data = message.d as LanyardPresence | undefined;
                    if (data?.discord_user) show({ ...shown(userId, data.discord_user, data), problem: null });
                    else if (message.t === 'INIT_STATE') show({ problem: NOT_FOUND });
                }
            };
            ws.onclose = event => {
                clearInterval(heartbeat);
                if (lifetime.disposed) return;
                show({ connected: false });
                if (event.code === 4004 || event.code === 4006) show({ problem: INVALID });
                else if (event.code !== 1000) retry = setTimeout(connect, RECONNECT_MS);
            };
            ws.onerror = () => {
                clearInterval(heartbeat);
                if (lifetime.disposed) return;
                show({ connected: false });
                if (ws.readyState !== ws.CLOSED) ws.close();
            };
        };
        lifetime.own(() => {
            clearInterval(heartbeat);
            clearTimeout(retry);
            socket?.close();
        });
        connect();
    },
};
