import { requestUrl } from 'obsidian';
import type { Resource } from '../../src/markup/kernel/resources';
import type { Recipe } from '../recipe';
import { presence } from './lanyard';

/** An application's icon address, read from Discord's public RPC endpoint; null when it has none or the read fails. */
const icon: Resource<{ application: string }, string | null> = {
    key: ({ application }) => String(application),
    open({ application }, sink) {
        if (typeof application !== 'string' || !application) throw new Error('icon requires an application id');
        requestUrl({ url: `https://discord.com/api/v10/applications/${application}/rpc` })
            .then(response =>
                response.json?.icon
                    ? `https://cdn.discordapp.com/app-icons/${application}/${response.json.icon}.png`
                    : null,
            )
            .catch(() => null)
            .then(address => sink.ready(address));
    },
};

/** Time since `start` as m:ss, or h:mm:ss from an hour on. */
function elapsed(start: number, now: number): string {
    const seconds = Math.floor((now - start) / 1000),
        minutes = Math.floor(seconds / 60),
        hours = Math.floor(minutes / 60);
    const pad = (value: number) => String(value).padStart(2, '0');
    return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

const recipe: Recipe = () => ({
    resources: { presence, icon },
    functions: {
        elapsed: { parameters: ['start', 'now'], invoke: ({ start, now }) => elapsed(Number(start), Number(now)) },
    },
});
export default recipe;
