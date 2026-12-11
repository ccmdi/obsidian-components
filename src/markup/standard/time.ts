import { pure } from '../pure';
import { items } from './values';

const localDay = (year: number, month: number, day: number): Date | null => {
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
};
/** Calendar days are local; `YYYY-MM-DD` never means UTC midnight. */
function day(value: unknown): string {
    const ymd = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim()) : null;
    const date =
        typeof value === 'number' && Number.isFinite(value)
            ? new Date(value)
            : ymd
              ? localDay(+ymd[1], +ymd[2], +ymd[3])
              : null;
    if (!date) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const calendarDay = (value: unknown): Date | null => {
    const start = day(value);
    if (!start) return null;
    const [y, m, d] = start.split('-').map(Number);
    return new Date(y, m - 1, d);
};
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shift = (value: unknown, days: number): string => {
    const start = day(value);
    if (!start) return '';
    const [y, m, d] = start.split('-').map(Number);
    return day(new Date(y, m - 1, d + days).getTime());
};

/** A property value as an instant: a bare `YYYY-MM-DD` is local noon, other text is parsed by Date. */
function instant(value: unknown): number | null {
    if (!value) return null;
    if (typeof value === 'object' && (value as { ts?: unknown }).ts)
        return new Date((value as { ts: number }).ts).getTime();
    if (typeof value === 'string') {
        const time = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value).getTime();
        return Number.isNaN(time) ? null : time;
    }
    return typeof value === 'number' ? value : null;
}
const instants = (value: unknown): number[] =>
    items(value)
        .map(instant)
        .filter((time): time is number => time !== null);
const dayMs = 86400000;
const dayLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** Clock-free date arithmetic; the current time is always a Resource read. */
export const time = {
    isoDate: pure(['value'], ({ value }) => day(value)),
    addDays: pure(['value', 'days'], ({ value, days }) => shift(value, Number(days))),
    latestDate: pure(['values'], ({ values }) => {
        const times = instants(values);
        return times.length ? Math.max(...times) : null;
    }),
    earliestDate: pure(['values'], ({ values }) => {
        const times = instants(values);
        return times.length ? Math.min(...times) : null;
    }),
    /**
     * The whole days, hours, minutes and seconds left before an instant, from a clock reading that begins the tick the count is shown for:
     * only what is left once that tick has begun counts. Null when the instant is not after the reading.
     */
    timeLeft: pure(['target', 'now'], ({ target, now }) => {
        const span = Number(target) - Number(now),
            whole = (unit: number) => Math.ceil(span / unit) - 1;
        return span > 0
            ? { days: whole(dayMs), hours: whole(3600000) % 24, minutes: whole(60000) % 60, seconds: whole(1000) % 60 }
            : null;
    }),
    /**
     * Each local day from `start` to `end`, both included, with its label (`Mar 5`) and how many of the values fall on it;
     * each value is a date or a list of them, and one that reads as no date counts nowhere.
     */
    dayCounts: pure(['values', 'start', 'end'], ({ values, start, end }) => {
        const counts = new Map<string, number>();
        for (const value of items(values).flat()) {
            const at = instant(value),
                key = at === null ? '' : day(at);
            if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const first = day(instant(start)),
            last = day(instant(end)),
            days: { day: string; label: string; count: number }[] = [];
        if (!first || !last) return days;
        const [y, m, d] = first.split('-').map(Number);
        for (
            let at = new Date(y, m - 1, d), key = first;
            key <= last;
            at = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1), key = day(at.getTime())
        )
            days.push({ day: key, label: dayLabel.format(at), count: counts.get(key) ?? 0 });
        return days;
    }),
    /** The day of the week of a calendar day, 0 for Sunday; null for no day. */
    weekday: pure(['value'], ({ value }) => calendarDay(value)?.getDay() ?? null),
    /** How many days the month of a calendar day has; null for no day. */
    daysInMonth: pure(['value'], ({ value }) => {
        const date = calendarDay(value);
        return date && new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    }),
    /** The first day of the month of a calendar day. */
    monthStart: pure(['value'], ({ value }) => {
        const date = calendarDay(value);
        return date ? day(new Date(date.getFullYear(), date.getMonth(), 1).getTime()) : '';
    }),
    /** The same day of the month some months on, or the month's last day when it is shorter. */
    addMonths: pure(['value', 'months'], ({ value, months }) => {
        const date = calendarDay(value);
        if (!date) return '';
        const month = date.getMonth() + Number(months),
            last = new Date(date.getFullYear(), month + 1, 0).getDate();
        return day(new Date(date.getFullYear(), month, Math.min(date.getDate(), last)).getTime());
    }),
    /** An instant as a wall clock in a time zone shows it, the zone of this device when none is named: year, month and day, hour 0 to 23, minute, second, and weekday 0 for Sunday. */
    timeParts: pure(['instant', 'zone'], ({ instant, zone }) => {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: zone == null || zone === '' ? undefined : String(zone),
            hourCycle: 'h23',
            weekday: 'short',
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
        }).formatToParts(Number(instant));
        const part = (type: string) => parts.find(entry => entry.type === type)!.value;
        return {
            year: Number(part('year')),
            month: Number(part('month')),
            day: Number(part('day')),
            hour: Number(part('hour')),
            minute: Number(part('minute')),
            second: Number(part('second')),
            weekday: weekdays.indexOf(part('weekday')),
        };
    }),
};
