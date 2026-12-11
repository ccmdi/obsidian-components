import { pure } from '../pure';
import { Task } from './tasks';
import { items } from './values';

/** A note as tasks are gathered from it: a row of the notes a query matched, answering its tasks within a section. */
interface NoteTasks {
    path: string;
    name: string;
    mtime: number;
    tasks: Task[];
    [member: string]: unknown;
}
/**
 * An open task as an item shows it: its text, depth and note, its note's date, how many open tasks of its note share its text,
 * and a key telling it from them by how many of them follow it, so that ticking the first of them takes the key of the first away.
 */
export interface OpenTask {
    text: string;
    indent: number;
    path: string;
    time: number;
    alike: number;
    key: string;
    age?: number;
}
/** The open tasks of one note or heading, shown together under its name; `note` is the row its badge and meter read. */
export interface TaskGroup {
    name: string;
    path: string;
    note: Record<string, unknown>;
    tasks: OpenTask[];
}

const DAY = 24 * 60 * 60 * 1000;

/** When a note was written: the day a `YYYY-MM-DD` name holds, as Date parses that text, else its modification time. */
export const noteTime = (name: string, mtime: number): number =>
    /^\d{4}-\d{2}-\d{2}$/.test(name) ? new Date(name).getTime() : mtime;

/** Whole days from one time to another: one less than the rounded difference, never below none. */
const daysBetween = (from: number, to: number): number => Math.max(Math.round(Math.abs(from - to) / DAY) - 1, 0);

const notes = (value: unknown): NoteTasks[] => items(value) as NoteTasks[];
const capped = <T>(list: T[], limit: unknown): T[] =>
    typeof limit === 'number' && limit > 0 ? list.slice(0, limit) : list;

/** A note's open tasks in order. */
function opened(note: NoteTasks): OpenTask[] {
    const open = note.tasks.filter(task => !task.done),
        time = noteTime(note.name, note.mtime),
        alike = new Map<string, number>();
    for (const task of open) alike.set(task.text, (alike.get(task.text) ?? 0) + 1);
    const seen = new Map<string, number>();
    return open.map(task => {
        const before = seen.get(task.text) ?? 0,
            count = alike.get(task.text)!;
        seen.set(task.text, before + 1);
        return {
            text: task.text,
            indent: task.indent,
            path: note.path,
            time,
            alike: count,
            key: JSON.stringify([note.path, task.text, count - before - 1]),
        };
    });
}

/** A text as a number for sorting by a property: a number as it is, else the number its text starts with, else none. */
const ranking = (value: unknown): number => (typeof value === 'number' ? value : parseFloat(String(value)) || 0);

export const reminders = {
    /** The open tasks of the notes in turn, at most `limit` of them when it is positive. */
    openTasks: pure(['notes', 'limit'], ({ notes: list, limit }) => capped(notes(list).flatMap(opened), limit)),
    /**
     * One group for each note, every note given whether it holds open tasks or not, each holding at most `limit` of them:
     * by the number the `sort` property reads as, largest first, then by name; by name alone without one.
     */
    noteGroups: pure(['notes', 'sort', 'limit'], ({ notes: list, sort, limit }): TaskGroup[] =>
        notes(list)
            .map(note => ({ name: note.name, path: note.path, note, tasks: capped(opened(note), limit) }))
            .sort(
                (a, b) =>
                    (sort ? ranking(b.note[String(sort)]) - ranking(a.note[String(sort)]) : 0) ||
                    a.name.localeCompare(b.name),
            ),
    ),
    /**
     * One group for each heading open tasks sit under across the notes, in order of first appearance, `Other` for those under none,
     * each with the path and row of the note it first appeared in and at most `limit` tasks.
     */
    headingGroups: pure(['notes', 'limit'], ({ notes: list, limit }): TaskGroup[] => {
        const groups = new Map<string, TaskGroup>();
        for (const note of notes(list)) {
            const open = opened(note);
            note.tasks
                .filter(task => !task.done)
                .forEach((task, at) => {
                    const name = task.heading ?? 'Other';
                    if (!groups.has(name)) groups.set(name, { name, path: note.path, note, tasks: [] });
                    groups.get(name)!.tasks.push(open[at]);
                });
        }
        return [...groups.values()].map(group => ({ ...group, tasks: capped(group.tasks, limit) }));
    }),
    /**
     * Tasks with their age in days at `now`: from the oldest of the notes within `monthsBack` months of 30 days holding the same text, open or ticked,
     * else from the date of their own note.
     */
    withAges: pure(['tasks', 'notes', 'now', 'monthsBack'], ({ tasks, notes: list, now, monthsBack }) => {
        const cutoff = Number(now) - Number(monthsBack) * 30 * DAY,
            firstSeen = new Map<string, number>();
        const dated = notes(list)
            .map(note => ({ note, time: noteTime(note.name, note.mtime) }))
            .filter(({ time }) => time >= cutoff)
            .sort((a, b) => a.time - b.time);
        for (const { note, time } of dated)
            for (const task of note.tasks) if (!firstSeen.has(task.text)) firstSeen.set(task.text, time);
        return (items(tasks) as OpenTask[]).map(task => ({
            ...task,
            age: daysBetween(Number(now), firstSeen.get(task.text) ?? task.time),
        }));
    }),
    /** The notes dated within `monthsBack` calendar months before `now`, in their order. */
    recentNotes: pure(['notes', 'now', 'monthsBack'], ({ notes: list, now, monthsBack }) => {
        const start = new Date(Number(now));
        start.setMonth(start.getMonth() - Number(monthsBack));
        return notes(list).filter(note => noteTime(note.name, note.mtime) >= start.getTime());
    }),
    /**
     * Each text of the tasks of notes given newest first, once: from the newest note holding it, unless it is ticked there, aged from the oldest,
     * in the order `sort` names: `age`, `ctime`, `mtime`, `date`, `text` or `note.frontmatter.<property>`.
     */
    latestTasks: pure(['notes', 'now', 'sort'], ({ notes: list, now, sort }) => {
        const texts = new Map<string, { first: number; last: number; note: NoteTasks; done: boolean }>();
        for (const note of notes(list)) {
            const time = noteTime(note.name, note.mtime),
                ticked = new Set(note.tasks.filter(task => task.done).map(task => task.text));
            for (const task of note.tasks) {
                const known = texts.get(task.text);
                if (!known) {
                    texts.set(task.text, { first: time, last: time, note, done: ticked.has(task.text) });
                    continue;
                }
                if (time < known.first) known.first = time;
                if (time > known.last) Object.assign(known, { last: time, note, done: ticked.has(task.text) });
            }
        }
        const found = [...texts]
            .filter(([, seen]) => !seen.done)
            .map(([text, seen]) => ({ text, seen, age: daysBetween(Number(now), seen.first) }));
        const by = String(sort),
            property = /^note\.frontmatter\.(.+)$/.exec(by)?.[1];
        const order = (a: (typeof found)[number], b: (typeof found)[number]): number => {
            switch (by) {
                case 'ctime':
                    return Number(a.seen.note.ctime ?? 0) - Number(b.seen.note.ctime ?? 0);
                case 'mtime':
                    return b.seen.note.mtime - a.seen.note.mtime;
                case 'date':
                    return b.seen.last - a.seen.last;
                case 'text':
                    return a.text.localeCompare(b.text);
            }
            const [left, right] = property === undefined ? [] : [a.seen.note[property], b.seen.note[property]];
            if (typeof left === 'number' && typeof right === 'number') return right - left;
            if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right);
            return b.age - a.age;
        };
        return found.sort(order).map(({ text, seen, age }): OpenTask => ({
            text,
            indent: 0,
            path: seen.note.path,
            time: seen.last,
            alike: 1,
            key: JSON.stringify([seen.note.path, text, 0]),
            age,
        }));
    }),
};
