# Components

Live components for Obsidian notes and the sidebar: cards, reminders, timelines, a calendar, a launcher, charts, a drag-and-drop widget space and more. You write them as markup in a `component` code block, and they update when the notes they read change.

![](images/preview.png)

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
```
````

Anything you use often can be written once as your own component in a `.component` file. Extras like a gym tracker, GitHub stats or a Discord status are [recipes](recipes) you copy into your vault.

## Docs

- [Using and writing components](docs/components.md)
- [Built-in components](docs/built-ins.md)
- [Recipes](recipes/README.md), and [making one](docs/recipes.md)
