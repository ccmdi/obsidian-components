# Built-in components

Each one is a `.component` file in [`src/markup/compositions/`](../src/markup/compositions); its `Arg` lines are the arguments it takes. Everything more specific lives in [recipes](../recipes).

| Call | What it is |
|---|---|
| `reminders` | Open tasks from matched notes, flat, tiered or from stored rows |
| `timeline`, `timeline-done` | Recent periodic notes (e.g. dailies) with their journals and finished tasks; see [below](#timeline) |
| `cards` | Cards over the notes of a folder or a query, as tiles, rows or panels |
| `row-cards`, `panel-cards`, `tile-cards` | Cards over a list of rows, with `row-card`, `panel-card` and `tile-card` for each |
| `launcher`, `launcher-chips` | An icon grid or chip row of bookmark groups or query results |
| `columns`, `column` | Child components side by side, stacking on narrow screens |
| `widget-space` | A draggable stack of components, mostly for the sidebar |
| `note-embed` | Another note, or one heading of it |
| `navigate` | Previous and next links between dated notes |
| `calendar` | A month calendar for daily notes |
| `kanban` | A board of notes grouped by a status property |
| `analytics` | Link and tag statistics of the vault or a folder |
| `places` | Visited places from a folder or a property |
| `stat-chart` | Counts of a date property over time |
| `progress-bar` | A 0-100 bar |
| `property-button` | A button that edits a property of its note |
| `property-status` | A property's history shown as a stat |
| `countdown` | Time left until a date |
| `clock` | A digital, analog, binary or matrix clock |
| `media` | An image or video picked from a folder |
| `collapsible`, `pill`, `meter`, `tag`, `tags`, `icon-button`, `stat-card` | Small pieces to build your own components from |

## timeline

Markup inside a `timeline` shows on each day's card, with `day.start` and `day.end` (the day's bounds in ms) in scope. `timeline-done` lists tasks done in other notes, `notes` being a list of `{ path, tasks }`. That list comes from a resource in your own [recipe](recipes.md), here a `tasks/done` that reads the tasks ticked between two times:

```
<timeline query="file.inFolder('Daily')" limit={4}>
 <Boundary>
  <Read name="done" from="tasks/done" start={day.start} end={day.end} query="file.inFolder('Projects')"/>
  <timeline-done notes={done}/>
  <template:error/>
 </Boundary>
</timeline>
```

The `Boundary` keeps the days showing while the done lists load, and shows none if the resource isn't installed.
