/** What a task's checkbox mark says of it: ticked done, still open (blank, half done or rescheduled), or closed any other way. */
export type TaskMark = 'done' | 'open' | 'closed';
export const taskMark = (mark: string): TaskMark =>
    'xX'.includes(mark) ? 'done' : ' /R'.includes(mark) ? 'open' : 'closed';

/** A `- [ ]` task line of a note: its text, whether it is ticked, the heading it sits under and its nesting depth. */
export interface Task {
    text: string;
    done: boolean;
    heading: string | null;
    indent: number;
}

/** The positions of the lines a section spans: after the line reading `section`, up to the next heading of its level or higher; every line without one, none when it is missing. */
function sectionRange(lines: string[], section: string): { start: number; end: number } {
    if (!section) return { start: 0, end: lines.length };
    const at = lines.findIndex(line => line.trim() === section);
    if (at === -1) return { start: 0, end: 0 };
    const level = section.match(/^(#{1,6}) /)?.[1].length ?? 2,
        boundary = new RegExp(`^#{1,${level}} `);
    const end = lines.findIndex((line, index) => index > at && boundary.test(line.trim()));
    return { start: at + 1, end: end === -1 ? lines.length : end };
}

/** A line as the task it holds: its mark, its text and its nesting depth; null when it holds none. */
function taskLine(line: string): { mark: TaskMark; text: string; indent: number } | null {
    const task = line.trim().match(/^- \[(.)\] (.+)$/);
    if (!task) return null;
    const space = line.match(/^(\s*)/)![1];
    return {
        mark: taskMark(task[1]),
        text: task[2],
        indent: (space.match(/\t/g) ?? []).length + Math.floor(space.replace(/\t/g, '').length / 2),
    };
}

/** The open and ticked tasks of a note's text, within a section when one is named; a line is read without regard to code fences. */
export function tasks(text: string, section: string): Task[] {
    const found: Task[] = [],
        lines = text.split('\n'),
        { start, end } = sectionRange(lines, section);
    let heading: string | null = null;
    for (const line of lines.slice(start, end)) {
        const title = line.trim().match(/^#{1,6} (.+)$/);
        if (title) {
            heading = title[1].trim();
            continue;
        }
        const task = taskLine(line);
        if (task && task.mark !== 'closed')
            found.push({ text: task.text, done: task.mark === 'done', heading, indent: task.indent });
    }
    return found;
}

/** A note's text with the first open task of this text within the section ticked, the task read as `tasks` reads it; null when the section holds none. */
export function tickTask(text: string, section: string, task: string): string | null {
    const lines = text.split('\n'),
        { start, end } = sectionRange(lines, section);
    for (let at = start; at < end; at++) {
        const found = taskLine(lines[at]);
        if (found?.mark !== 'open' || found.text !== task) continue;
        lines[at] = lines[at].replace(/^(\s*- \[)./, '$1x');
        return lines.join('\n');
    }
    return null;
}
