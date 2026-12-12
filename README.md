# Components

Live widgets for Obsidian notes and the sidebar: reminders, timelines, a calendar, kanban boards, cards, charts, clocks and more.

![](images/preview.png)

- One line to use. `<calendar/>` in a `component` code block is a calendar.
- Components read the note's properties and update live. Change `progress` in the frontmatter and the bar moves with it.
- Arguments take expressions, e.g. `{round(fm.read / fm.pages * 100)}` or `when={fm.status == "reading"}`.
- Any component opens in the sidebar and follows the note you're on. The widget space stacks them, and you drag to reorder.
- Write your own components in `.component` files, out of the built-ins and plain HTML.
- **Check components** in the command palette finds broken blocks across the whole vault without rendering anything.

## Install

Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/components/`, then turn **Components** on in **Settings → Community plugins**.

## Use

````
```component
<calendar/>
```
````

````
```component
<progress-bar progress={fm.progress}/>
<countdown date={fm.due}/>
```
````

Extras like a gym tracker, GitHub stats or a Discord status are [recipes](recipes) you copy into your vault.

## Docs

- [Using and writing components](docs/components.md)
- [Built-in components](docs/built-ins.md)
- [Recipes](recipes/README.md), and [making one](docs/recipes.md)
