import { test } from 'node:test';
import { strict as assert } from 'assert';
import { notes, records } from './fixtures';
import { readFileSync } from 'fs';
import { Cell } from '../src/markup/kernel/cell';
import { Lifetime } from '../src/markup/kernel/lifetime';
import { Resource, ResourceStore } from '../src/markup/kernel/resources';
import { noteProperty, propertyLocation } from '../src/markup/adapters/obsidian/properties';
import { installPackage } from '../src/markup/package';
import { pure } from '../src/markup/pure';
import { Registry } from '../src/markup/view/registry';
import recipe from '../recipes/gym/index';
import { summary } from '../recipes/gym/summary';
import { WorkoutRow, WorkoutSet } from '../recipes/gym/types';
import { builtins } from './builtins';
import { mountBlock } from './mount';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
};

const gymSources = ['gym.component', 'gym.css'].map(file => ({
    path: `gym/${file}`,
    text: readFileSync(`recipes/gym/${file}`, 'utf8'),
}));
const longDate = (value: unknown, options: Intl.DateTimeFormatOptions) =>
    new Date(`${value}T00:00:00`).toLocaleDateString('en-US', options);

/** A note's block of markup, mounted as the plugin mounts one, over the gym package and the Obsidian capabilities it calls. */
function gym(
    markup: string,
    frontmatter: Record<string, unknown> = {},
    rows: Cell<WorkoutRow[]> = new Cell<WorkoutRow[]>([]),
    now = 0,
) {
    const vault = notes({ 'Workout.md': frontmatter }, tick),
        registry = new Registry(),
        store = new ResourceStore(),
        owner = new Lifetime();
    const shown: string[] = [],
        ids = ['id-1', 'id-2'];
    builtins(registry);
    installPackage(
        registry,
        { namespace: 'gym', sources: gymSources, ...recipe({ app: vault.app }) },
        (source, namespace) => (source.path.endsWith('.css') ? () => {} : registry.install(source, namespace)),
    );
    registry.resources.set('obsidian/propertyLocation', propertyLocation(vault.app));
    registry.resources.set('obsidian/rows', {
        key: input => input.query,
        open: (input: { query: string }, sink, lifetime) => {
            if (input.query !== 'gym notes') throw new Error(`Unexpected query ${input.query}`);
            rows.read.open(undefined, sink, lifetime);
        },
    } as Resource<{ query: string }, WorkoutRow[]>);
    registry.resources.set('obsidian/clock', {
        key: input => String(input.interval),
        open: (_input: { interval: number }, sink) => sink.ready(now),
    } as Resource<{ interval: number }, number>);
    registry.functions.set(
        'obsidian/dateFormat',
        pure(['value', 'pattern'], ({ value, pattern }) =>
            pattern === 'MMM D'
                ? longDate(value, { month: 'short', day: 'numeric' })
                : pattern === 'MMMM D, YYYY'
                  ? longDate(value, { year: 'numeric', month: 'long', day: 'numeric' })
                  : assert.fail(`Unexpected pattern ${pattern}`),
        ),
    );
    registry.commands.set('obsidian/notice', ({ message }) => {
        shown.push(String(message));
    });
    registry.commands.set('obsidian/uniqueId', () => ids.shift());
    const { el } = mountBlock(
        { registry, store, owner, properties: noteProperty(vault.app) },
        { path: 'Workout.md', text: markup },
    );
    const withClass = (name: string) =>
        el.elements().filter(node => (node.getAttribute('class') ?? '').split(' ').includes(name));
    const tagged = (name: string) => el.elements().filter(node => node.localName === name);
    return {
        el,
        vault,
        shown,
        withClass,
        tagged,
        dispose() {
            owner.dispose();
            store.dispose();
        },
    };
}

const set = (
    setNumber: number,
    targetReps: string,
    targetWeight: string,
    actualReps = '',
    actualWeight = '',
    completed = false,
): WorkoutSet => ({ setNumber, targetReps, targetWeight, actualReps, actualWeight, completed });
const workout = () => [
    { name: 'Squat', routine: 'Legs', sets: [set(1, '5', '100'), set(2, '5', '100', '5', '100', true)] },
    { name: 'Press', routine: 'Arms', sets: [set(1, '8', '')] },
    { name: 'Lunge', routine: 'Legs', sets: [set(1, '10', '')] },
];
/** The tracker's markup: a section per routine in first-seen order, a row per set, the exercise name spanning its rows. */
const trackerHtml = (sections: [string, string][]) =>
    '<div class="gym-routine-container"><div class="gym-routine-main">' +
    sections
        .map(
            ([routine, rows]) =>
                `<div class="gym-routine-view-section"><h3 class="gym-section-title">${routine}</h3><div class="gym-routine-table-container"><table class="gym-routine-table"><thead><tr>` +
                '<th class="exercise-name">Exercise</th><th class="set-number">Set</th><th class="reps-cell">Reps</th><th class="weight-cell">Weight</th><th class="complete-cell">✓</th></tr></thead>' +
                `<tbody>${rows}</tbody></table></div></div>`,
        )
        .join('') +
    '</div></div>';
const field = (value: string, placeholder: string) =>
    `<input type="number" value="${value}"${placeholder ? ` placeholder="${placeholder}"` : ''} inputmode="numeric"></input>`;
const setRow = (exercise: { name: string; sets: WorkoutSet[] }, at: number) => {
    const done = exercise.sets[at],
        classes = [done.completed ? 'completed' : '', at === 0 ? 'exercise-start' : ''].filter(Boolean).join(' ');
    return (
        `<tr${classes ? ` class="${classes}"` : ''}>${at === 0 ? `<td class="exercise-name" rowspan="${exercise.sets.length}">${exercise.name}</td>` : ''}<td class="set-number">${done.setNumber}</td>` +
        `<td class="reps-cell">${field(done.actualReps, done.targetReps)}</td><td class="weight-cell">${field(done.actualWeight, done.targetWeight)}</td>` +
        `<td class="complete-cell"><div class="checkbox-wrap"><input type="checkbox"${done.completed ? ' checked=""' : ''}></input></div></td></tr>`
    );
};
const rowsOf = (exercises: { name: string; sets: WorkoutSet[] }[]) =>
    exercises.map(exercise => exercise.sets.map((_, at) => setRow(exercise, at)).join('')).join('');

const routines = () => [
    {
        id: 'r1',
        name: 'Upper',
        days: ['Mon', 'Wed'],
        exercises: [
            { name: 'Pushup', sets: '3', reps: '10', weight: '' },
            { name: '', sets: 4, reps: '', weight: '20' },
        ],
    },
];
const menuHeader =
    '<div class="gym-routine-container"><div class="gym-routine-header"><div class="empty-column"></div><h2>Gym Routines</h2><button class="add-routine-btn">+</button></div><div class="gym-routine-main">';
const card = (name: string, days: string, count: number) =>
    `<div class="gym-routine-card"><div class="gym-routine-card-header"><h3>${name}</h3><button class="edit-btn">Edit</button></div>` +
    `<div class="info"><strong>Days: </strong>${days}</div><div class="info"><strong>Exercises: </strong>${count} exercises</div></div>`;
const dayButtons = (selected: string[]) =>
    [
        ['M', 'Mon'],
        ['T', 'Tue'],
        ['W', 'Wed'],
        ['T', 'Thu'],
        ['F', 'Fri'],
        ['S', 'Sat'],
        ['S', 'Sun'],
    ]
        .map(([letter, day]) => `<button${selected.includes(day) ? ' class="selected"' : ''}>${letter}</button>`)
        .join('');
const exerciseRow = (exercise: Record<string, unknown>) =>
    `<div class="gym-routine-exercise-row"><input type="text" value="${exercise.name}" placeholder="Exercise name"></input>` +
    `<input type="number" value="${exercise.sets}" placeholder="Sets"></input><input type="number" value="${exercise.reps}" placeholder="Reps"></input>` +
    `<input type="text" value="${exercise.weight}" placeholder="Weight"></input><button class="remove-btn">×</button></div>`;
const form = (editing: boolean, name: string, days: string[], exercises: Record<string, unknown>[]) =>
    menuHeader +
    '<div class="gym-routine-form"><div class="gym-routine-form-header"><button class="back-btn">←</button>' +
    `<h3>${editing ? 'Edit Routine' : 'Create New Routine'}</h3></div><div class="gym-routine-form-content"><div class="gym-routine-form-section"><label>Routine Name</label><input type="text" value="${name}" placeholder="Enter routine name..."></input></div>` +
    `<div class="gym-routine-form-section"><label>Days of the Week</label><div class="gym-routine-days">${dayButtons(days)}</div></div>` +
    '<div class="gym-routine-form-section"><div class="gym-routine-exercises-header"><div></div><label>Exercises</label><button class="add-exercise-btn">+</button></div>' +
    `<div>${exercises.length ? exercises.map(exerciseRow).join('') : '<div class="gym-routine-exercises-empty">No exercises added yet.</div>'}</div></div>` +
    `<div class="gym-routine-form-buttons"><button class="save-btn">${editing ? 'Update Routine' : 'Create Routine'}</button>${editing ? '<button class="delete-btn">Delete</button>' : ''}</div></div></div></div></div>`;

/** Invented workout notes: three with exercises, one without, the newest by name first once sorted. */
const workoutRows = (): WorkoutRow[] => [
    {
        name: '2031-01-05',
        date: '2031-01-05',
        exercises: [{ name: 'Squat', routine: 'Legs', sets: [set(1, '8', '80', '8', '80', true)] }],
    },
    {
        name: '2031-03-10',
        date: '2031-03-10',
        routines: [{ name: 'Legs' }],
        exercises: [
            {
                name: 'Squat',
                routine: 'Legs',
                sets: [set(1, '5', '100', '5', '100', true), set(2, '5', '100', '6', '105', true)],
            },
        ],
    },
    { name: '2031-03-12', date: '2031-03-12', exercises: [] },
    {
        name: '2031-03-01',
        date: '2031-03-01',
        routines: [{ name: 'Legs' }, { name: 'Arms' }],
        exercises: [
            { name: 'Squat', routine: 'Legs', sets: [set(1, '5', '100', '4', '95', true), set(2, '5', '100')] },
            { name: 'Curl', routine: 'Arms', sets: [set(1, '12', '', '', '', true)] },
        ],
    },
];
const noon = new Date(2031, 2, 15, 12).getTime();

async function main() {
    await test('the stats summary folds workout notes per exercise, the past 30 days ending now', () => {
        const figures = summary(workoutRows(), noon);
        assert.deepEqual(
            { ...figures, exercises: undefined, progress: undefined, latest: undefined },
            {
                workouts: 3,
                completedSets: 5,
                totalSets: 6,
                recentWorkouts: 2,
                exercises: undefined,
                progress: undefined,
                latest: undefined,
            },
        );
        assert.deepEqual(
            figures.exercises,
            records(
                ['name', 'sessions', 'completedSets', 'totalSets', 'maxReps', 'avgReps', 'maxWeight', 'lastPerformed'],
                [
                    ['Squat', 3, 4, 5, 8, 6, 105, '2031-03-10'],
                    ['Curl', 1, 1, 1, 12, 12, 0, '2031-03-01'],
                ],
            ),
        );
        assert.deepEqual(
            figures.progress,
            records(
                ['name', 'sessions', 'maxRepsChange', 'avgRepsChange', 'weightChange', 'volumeTrend', 'lastWorkout'],
                [
                    ['Squat', 2, 4, 0, 10, 'Increasing', '2031-03-10'],
                    ['Curl', 1, 12, 12, 0, 'Increasing', '2031-03-01'],
                ],
            ),
        );
        assert.deepEqual(figures.latest, [
            { date: '2031-03-10', routines: 'Legs', completedSets: 2, totalSets: 2 },
            { date: '2031-03-01', routines: 'Legs, Arms', completedSets: 2, totalSets: 3 },
            { date: '2031-01-05', routines: null, completedSets: 1, totalSets: 1 },
        ]);
        const later = summary(workoutRows(), new Date(2031, 3, 30, 12).getTime());
        assert.deepEqual([later.recentWorkouts, later.progress], [0, []]);
        const falling = summary(
            [
                {
                    name: '2031-03-02',
                    date: '2031-03-02',
                    exercises: [
                        {
                            name: 'Row',
                            routine: 'Back',
                            sets: [set(1, '10', '50', '12', '60', true), set(2, '10', '50', '9', '', true)],
                        },
                    ],
                },
                {
                    name: '2031-03-09',
                    date: '2031-03-09',
                    exercises: [
                        {
                            name: 'Row',
                            routine: 'Back',
                            sets: [set(1, '10', '50', '8', '55', true), set(2, '10', '50', '7', '52.5', true)],
                        },
                    ],
                },
            ],
            noon,
        );
        assert.deepEqual(
            falling.progress,
            records(
                ['name', 'sessions', 'maxRepsChange', 'avgRepsChange', 'weightChange', 'volumeTrend', 'lastWorkout'],
                [['Row', 2, 12, 3, -7.5, 'Stable', '2031-03-09']],
            ),
        );
        assert.deepEqual(summary([], noon), {
            workouts: 0,
            completedSets: 0,
            totalSets: 0,
            recentWorkouts: 0,
            exercises: [],
            progress: [],
            latest: [],
        });
    });

    await test('the workout tracker draws sections and rows from the host note exercises, or an empty line', async () => {
        const block = gym('<gym:workout-tracker/>', { exercises: workout() });
        await settle();
        const [squat, press, lunge] = workout();
        assert.equal(
            block.el.innerHTML,
            trackerHtml([
                ['Legs', rowsOf([squat, lunge])],
                ['Arms', rowsOf([press])],
            ]),
        );
        block.dispose();
        for (const frontmatter of [{}, { exercises: [] }]) {
            const empty = gym('<gym:workout-tracker/>', frontmatter);
            await settle();
            assert.equal(empty.el.innerHTML, '<p>No exercises found for today</p>');
            empty.dispose();
        }
    });

    await test('each change to reps, weight or a checkbox writes the exercises, typed text kept as text, two changes at once both land, and an outside edit redraws', async () => {
        const block = gym('<gym:workout-tracker/>', { exercises: workout() });
        await settle();
        const expected = workout(),
            inputs = () => block.tagged('input');
        const write = async (at: number, target: Record<string, unknown>) => {
            inputs()[at].dispatch('change', { target });
            await settle();
        };
        await write(6, { type: 'number', value: '12', valueAsNumber: 12 });
        expected[2].sets[0].actualReps = '12';
        assert.equal(JSON.stringify(block.vault.values('Workout.md').exercises), JSON.stringify(expected));
        await write(1, { type: 'number', value: '102.50', valueAsNumber: 102.5 });
        expected[0].sets[0].actualWeight = '102.50';
        assert.equal(JSON.stringify(block.vault.values('Workout.md').exercises), JSON.stringify(expected));
        await write(11, { type: 'checkbox', value: 'on', checked: true });
        expected[1].sets[0].completed = true;
        assert.equal(JSON.stringify(block.vault.values('Workout.md').exercises), JSON.stringify(expected));
        await write(5, { type: 'checkbox', value: 'on', checked: false });
        expected[0].sets[1].completed = false;
        assert.equal(JSON.stringify(block.vault.values('Workout.md').exercises), JSON.stringify(expected));
        const [reps, tick] = [inputs()[0], inputs()[2]];
        reps.dispatch('change', { target: { type: 'number', value: '9', valueAsNumber: 9 } });
        tick.dispatch('change', { target: { type: 'checkbox', value: 'on', checked: true } });
        await settle();
        expected[0].sets[0].actualReps = '9';
        expected[0].sets[0].completed = true;
        assert.equal(JSON.stringify(block.vault.values('Workout.md').exercises), JSON.stringify(expected));
        const [squat, press, lunge] = expected;
        assert.equal(
            block.el.innerHTML,
            trackerHtml([
                ['Legs', rowsOf([squat, lunge])],
                ['Arms', rowsOf([press])],
            ]),
        );
        const outside = [{ name: 'Dip', routine: 'Arms', sets: [set(1, '15', '', '14', '', true)] }];
        block.vault.set('Workout.md', { exercises: outside });
        await settle();
        assert.equal(block.el.innerHTML, trackerHtml([['Arms', rowsOf(outside)]]));
        block.dispose();
    });

    await test('the routine menu lists, shows and edits routines in its views, and Back discards the draft', async () => {
        const block = gym('<gym:routine-menu/>', { routines: routines() }),
            click = async (node: { dispatch(name: string): void }) => {
                node.dispatch('click');
                await settle();
            };
        await settle();
        const list = menuHeader + `<div class="gym-routines-list">${card('Upper', 'Mon, Wed', 2)}</div></div></div>`;
        assert.equal(block.el.innerHTML, list);
        await click(block.withClass('gym-routine-card')[0]);
        assert.equal(
            block.el.innerHTML,
            menuHeader +
                '<div class="gym-routine-view"><div class="gym-routine-view-header"><div class="gym-routine-view-header-left"><button class="back-btn">←</button><h3>Upper</h3></div>' +
                '<button class="edit-btn">Edit Routine</button></div><div class="gym-routine-view-content"><div class="gym-routine-view-section"><h4>Schedule</h4><div class="schedule-info"><strong>Days: </strong>Mon, Wed</div></div>' +
                '<div class="gym-routine-table-container"><table class="gym-routine-table"><thead><tr><th>Exercise</th><th>Sets</th><th>Reps</th><th>Weight</th></tr></thead><tbody>' +
                '<tr><td>Pushup</td><td>3</td><td>10</td><td>-</td></tr><tr><td>Unnamed exercise</td><td>4</td><td>-</td><td>20</td></tr></tbody></table></div></div></div></div></div>',
        );
        await click(block.withClass('edit-btn')[0]);
        assert.equal(block.el.innerHTML, form(true, 'Upper', ['Mon', 'Wed'], routines()[0].exercises));
        await click(block.withClass('gym-routine-days')[0].elements()[1]);
        block.tagged('input')[0].dispatch('input', { target: { type: 'text', value: 'Lower' } });
        await settle();
        await click(block.withClass('add-exercise-btn')[0]);
        assert.equal(
            block.el.innerHTML,
            form(
                true,
                'Lower',
                ['Mon', 'Wed', 'Tue'],
                [...routines()[0].exercises, { name: '', sets: '', reps: '', weight: '' }],
            ),
        );
        await click(block.withClass('back-btn')[0]);
        assert.equal(block.el.innerHTML, list);
        assert.deepEqual(block.vault.values('Workout.md').routines, routines());
        await click(block.withClass('edit-btn')[0]);
        assert.equal(block.el.innerHTML, form(true, 'Upper', ['Mon', 'Wed'], routines()[0].exercises));
        block.dispose();
        const empty = gym('<gym:routine-menu/>');
        await settle();
        assert.equal(
            empty.el.innerHTML,
            menuHeader +
                '<div class="gym-routine-empty"><p>No routines yet. Create your first workout routine!</p></div></div></div>',
        );
        empty.dispose();
    });

    await test('the routine menu adds, edits and deletes routines, writing them to the host note', async () => {
        const block = gym('<gym:routine-menu/>', { routines: routines() }),
            click = async (node: { dispatch(name: string): void }) => {
                node.dispatch('click');
                await settle();
            };
        const stored = () => JSON.stringify(block.vault.values('Workout.md').routines);
        await settle();
        await click(block.withClass('edit-btn')[0]);
        const days = () => block.withClass('gym-routine-days')[0].elements();
        await click(days()[0]);
        await click(days()[0]);
        block.tagged('input')[3].dispatch('change', { target: { type: 'number', value: '12', valueAsNumber: 12 } });
        await settle();
        await click(block.withClass('remove-btn')[1]);
        await click(block.withClass('save-btn')[0]);
        const edited = routines();
        edited[0].days = ['Wed', 'Mon'];
        edited[0].exercises[0].reps = '12';
        edited[0].exercises.splice(1, 1);
        assert.equal(stored(), JSON.stringify(edited));
        assert.equal(
            block.el.innerHTML,
            menuHeader + `<div class="gym-routines-list">${card('Upper', 'Wed, Mon', 1)}</div></div></div>`,
        );

        await click(block.withClass('add-routine-btn')[0]);
        assert.equal(block.el.innerHTML, form(false, '', [], []));
        await click(block.withClass('save-btn')[0]);
        assert.deepEqual(block.shown, ['Please enter a routine name']);
        assert.equal(stored(), JSON.stringify(edited));
        block.tagged('input')[0].dispatch('input', { target: { type: 'text', value: '  Legs ' } });
        await settle();
        await click(days()[4]);
        await click(block.withClass('add-exercise-btn')[0]);
        block.tagged('input')[1].dispatch('change', { target: { type: 'text', value: 'Squat' } });
        await settle();
        block.tagged('input')[2].dispatch('change', { target: { type: 'number', value: '5', valueAsNumber: 5 } });
        await settle();
        await click(block.withClass('save-btn')[0]);
        const created = [
            ...edited,
            {
                id: 'id-1',
                name: 'Legs',
                days: ['Fri'],
                exercises: [{ name: 'Squat', sets: '5', reps: '', weight: '' }],
            },
        ];
        assert.equal(stored(), JSON.stringify(created));
        assert.equal(
            block.el.innerHTML,
            menuHeader +
                `<div class="gym-routines-list">${card('Upper', 'Wed, Mon', 1)}${card('Legs', 'Fri', 1)}</div></div></div>`,
        );

        await click(block.withClass('edit-btn')[0]);
        await click(block.withClass('delete-btn')[0]);
        assert.equal(stored(), JSON.stringify(created.slice(1)));
        assert.deepEqual(block.shown, ['Please enter a routine name', 'Routine deleted']);
        assert.equal(
            block.el.innerHTML,
            menuHeader + `<div class="gym-routines-list">${card('Legs', 'Fri', 1)}</div></div></div>`,
        );
        block.dispose();
    });

    await test('the stats block draws cards, tables, change classes and recent workouts from the rows of its query', async () => {
        const rows = new Cell(workoutRows()),
            block = gym('<gym:stats query="gym notes"/>', {}, rows, noon);
        await settle();
        const head = (names: string[]) => `<thead><tr>${names.map(name => `<th>${name}</th>`).join('')}</tr></thead>`;
        const table = (names: string[], body: string) =>
            `<div class="gym-routine-table-container"><table class="gym-routine-table">${head(names)}<tbody>${body}</tbody></table></div>`;
        const section = (title: string, body: string) =>
            `<div class="gym-routine-view-section"><h3 class="gym-section-title">${title}</h3>${body}</div>`;
        const stat = (value: string, label: string) =>
            `<div class="gym-stat-card"><div class="gym-stat-value">${value}</div><div class="gym-stat-label">${label}</div></div>`;
        const change = (kind: string, text: string) => `<td><span class="gym-change-${kind}">${text}</span></td>`;
        const card = (date: string, routine: string, sets: string) =>
            `<div class="gym-workout-card"><div class="gym-workout-date">${date}</div><div class="gym-workout-routine">Routine: ${routine}</div><div class="gym-workout-sets">${sets}</div></div>`;
        const progress = [
            'Exercise',
            'Sessions',
            'Max Reps Δ',
            'Avg Reps Δ',
            'Max Weight Δ',
            'Volume Trend',
            'Last Session',
        ];
        const frame = (sections: string) =>
            '<div class="gym-routine-container"><div class="gym-routine-header"><div></div><h2>Exercise Analytics</h2><div></div></div><div class="gym-routine-main">' +
            sections +
            '</div></div>';
        const summaryStats = section(
            'Summary Stats',
            '<div class="gym-stats-grid">' +
                stat('3', 'Total Workouts') +
                stat('5', 'Total Sets Completed') +
                stat('2', 'Unique Exercises') +
                stat('83%', 'Completion Rate') +
                stat('0.5/week', 'Weekly Frequency (30d)') +
                stat('Squat', 'Most Consistent Exercise') +
                '</div>',
        );
        const breakdown = section(
            'Exercise Breakdown',
            table(
                [
                    'Exercise',
                    'Sessions',
                    'Sets Complete',
                    'Completion %',
                    'Max Reps',
                    'Avg Reps',
                    'Max Weight',
                    'Last Done',
                ],
                '<tr><td class="text-left">Squat</td><td>3</td><td>4/5</td><td>80%</td><td>8</td><td>6</td><td>105</td><td>Mar 10</td></tr>' +
                    '<tr><td class="text-left">Curl</td><td>1</td><td>1/1</td><td>100%</td><td>12</td><td>12</td><td>-</td><td>Mar 1</td></tr>',
            ),
        );
        const recent = section(
            'Recent Activity',
            card('March 10, 2031', 'Legs', '2/2 sets completed (100%)') +
                card('March 1, 2031', 'Legs, Arms', '2/3 sets completed (67%)') +
                card('January 5, 2031', 'Unknown', '1/1 sets completed (100%)'),
        );
        assert.equal(
            block.el.innerHTML,
            frame(
                summaryStats +
                    section(
                        'Past 30 Days Progress',
                        table(
                            progress,
                            `<tr><td class="text-left">Squat</td><td>2</td>${change('positive', '+4')}${change('neutral', '\u2014')}${change('positive', '+10.0lbs')}<td>Increasing</td><td>Mar 10</td></tr>` +
                                `<tr><td class="text-left">Curl</td><td>1</td>${change('positive', '+12')}${change('positive', '+12 reps')}${change('neutral', '\u2014')}<td>Increasing</td><td>Mar 1</td></tr>`,
                        ),
                    ) +
                    breakdown +
                    recent,
            ),
        );
        rows.set([
            ...workoutRows(),
            {
                name: '2031-03-14',
                date: '2031-03-14',
                exercises: [
                    {
                        name: 'Row',
                        routine: 'Back',
                        sets: [set(1, '10', '50', '12', '60', true), set(2, '10', '50', '9', '52.5', true)],
                    },
                ],
            },
        ]);
        await settle();
        assert.match(
            block.el.innerHTML,
            /<td class="text-left">Row<\/td><td>1<\/td><td><span class="gym-change-positive">\+12<\/span><\/td><td><span class="gym-change-negative">-3 reps<\/span><\/td><td><span class="gym-change-negative">-7\.5lbs<\/span><\/td><td>Stable<\/td><td>Mar 14<\/td>/,
        );
        rows.set([]);
        await settle();
        assert.equal(block.el.innerHTML, '<p>No workout data found</p>');
        block.dispose();
        const old = gym('<gym:stats query="gym notes"/>', {}, new Cell([workoutRows()[0]]), noon);
        await settle();
        assert.match(
            old.el.innerHTML,
            /<tr><td class="no-data-cell" colspan="7">No exercise data found for the past 30 days<\/td><\/tr>/,
        );
        old.dispose();
    });

    await test('a block whose package is not installed says so in the block', async () => {
        const vault = notes({ 'Workout.md': {} }, tick),
            registry = new Registry(),
            owner = new Lifetime(),
            store = new ResourceStore();
        builtins(registry);
        const { el } = mountBlock(
            { registry, store, owner, properties: noteProperty(vault.app) },
            { path: 'Workout.md', text: '<gym:workout-tracker/>' },
        );
        await settle();
        assert.equal(
            el.innerHTML,
            '<div class="component-error" role="alert">Workout.md:1:1: Unknown definitions name gym:workout-tracker</div>',
        );
        owner.dispose();
        store.dispose();
    });
}
void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
