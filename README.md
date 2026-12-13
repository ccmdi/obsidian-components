# Components

Adds a clean, lightweight, and modular component language to Obsidian notes and sidebars.

![](images/preview.png)

## Install

Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/components/`, then turn **Components** on in **Settings → Community plugins**.

## Use

The structured language creates a tree that suits the reactivity, read, and write access a resuable visual element in Obsidian would need. It makes creating composable visual elements extremely simple.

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

You can write arbitrary components into your vault using the syntax of the language. [Recipes](recipes) are premade ones available in this repo.

## Docs

- [Using and writing components](docs/components.md)
- [Built-in components](docs/built-ins.md)
- [Recipes](recipes/README.md), and [making one](docs/recipes.md)
