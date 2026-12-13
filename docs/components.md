# Using and writing components

## In a note

A component is a call inside a `component` code block. Similar to HTML, arguments are attributes. Text goes in quotes, anything else goes in braces.

````
```component
<clock type="analog" size={150}/>
```
````

A block can hold several calls, plain HTML (`html:div`, `html:p`, ...) and text. Braces take expressions like `{fm.progress}`, `{round(fm.read / fm.pages * 100)}`, `"by {fm.author}"` inside quotes.

- `fm.x` reads property `x` of the note the block is in, and the block redraws when it changes.
- `host.path` is the path of that note.
- `when={...}` on any element or call shows it only while the expression is true.
- `css:margin-top="2em"` sets a style, `class="..."` a class.

Every function is called in braces. There are no list or record literals: write `array(a, b)` and `record("key", value)`.

**Place component** (command palette) picks a component, asks for its arguments and puts its block at the cursor. Right-click a block that's a single call for **Edit**, which changes its arguments in the same form and leaves the rest of the block as written.

## In the sidebar

**Open component in sidebar** (command palette) picks a component, asks for its arguments and opens it in the right sidebar, where it follows the note you're looking at. The ribbon's **Open widget space** opens a `widget-space`: double-click to add a widget, drag to reorder, middle-click to edit one and right-click to remove it.

## Your own components

Put `.component` files in your components folder (**Settings → Components folder**). Each one holds definitions, and saving a file reloads them everywhere.

A `Preset` is an existing component with some arguments filled in:

```
<Preset name="daily-nav" of="navigate" folder="Daily" dateFormat="MMMM Do"/>
```

A `Component` is written in full. `Arg` declares its arguments, read as `args.x`:

```
<Component name="book-progress" description="Pages read of a book note">
 <Arg name="label" type="string" default="Read"/>
 <Let name="done" value={round(fm.read / fm.pages * 100)}/>
 <html:p>{args.label}: {done}%</html:p>
 <progress-bar progress={done}/>
</Component>
```

Then any note can use `<book-progress/>`. A `.css` file in the same folder is loaded with them.

A `Component` can also have a `title` and an `icon` (a [Lucide](https://lucide.dev) name), which the pickers and its sidebar tab show. Without them they show its name written as a sentence (`daily-nav` reads "Daily nav") and a puzzle piece. A `Preset` shows the icon and description of the component it presets. `part={true}` marks a component that's only a piece of other components, so the pickers leave it out.

The building blocks:

| | |
|---|---|
| `<Arg name type default required description/>` | an argument, its description the help the arguments form shows. Types: `string`, `number`, `boolean`, `record`, `list`, `any`, `view` (markup passed in), `action` |
| `<Let name value={...}/>` | a name for a value |
| `<Read name from="..." .../>` | a live read, such as `obsidian/rows` (a query's notes), `obsidian/clock` or `obsidian/propertyLocation` |
| `<State name initial={...}>...</State>` | a value kept while the block is shown |
| `<Each items={...} as="row" key={...}>` | repeat for each item |
| `<Choose when={...}> ... <Else> ... </Else></Choose>` | one branch or the other |
| `<On event="click"><Invoke command="..." .../></On>` | run commands on an event, like `std/commit` to write a property |
| `<Host class="..." css:x="..."/>` | classes and styles on the block itself |
| `<Slot name="content"/>` | where a `view` argument's markup goes |

The built-in components are written the same way, in [`src/markup/compositions/`](../src/markup/compositions). They're the best examples to copy from.

Queries are Obsidian Bases: a base file and view (`Reading.base#Current`) or a filter (`file.inFolder("Daily")`). The plugin adds `WHERE`, `SUM` and `UNLESS` on top.

## Scripts and packages

Two things run JavaScript, and both only while **Trust scripts** is on in the settings:

- A script in a note, `<obsidian:script source={host.path}><![js[ ... ]js]></obsidian:script>`. It runs with `app`, `el` (its element), `ctx`, `api` (query and DOM helpers, `loadScript`, `watch`, `cleanup`, `refresh`) and `obsidian`, and runs again when a Base it queried changes. With the switch off it draws nothing.
- `.js` files in the components folder. Each runs on startup with `api`, `app` and `obsidian`, and installs a package with `api.install(...)`. This is how [recipes](../recipes) load.

## Settings

| | |
|---|---|
| Container margin | space around each component block, in pixels |
| Components folder | where `.component`, `.css` and package `.js` files load from |
| Trust scripts | run scripts in notes and the folder's `.js` packages |
