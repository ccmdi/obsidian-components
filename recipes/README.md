# Recipes

Recipes are components too specific to ship inside the plugin: a gym tracker, a Discord status, GitHub stats. Once installed they work like the built-in ones.

## Install one

1. Turn on **Trust scripts** in the plugin settings.
2. Set **Settings → Components folder** to a folder in your vault, e.g. `Files/JS/components`.
3. Copy the recipe's file from [`dist/`](dist) into that folder.

The plugin loads the folder on startup and reloads it when a file in it changes.

| Recipe | File | Components |
|---|---|---|
| Gym | `dist/gym.js` | `gym:workout-tracker`, `gym:routine-menu`, `gym:stats` |
| GitHub | `dist/github.js` | `github:stats`, `github:notifications` |
| Discord | `dist/discord.js` | `discord:status` |
| Cocytus | `dist/cocytus.js` | `cocytus/completions`, the tasks ticked each day from the Cocytus plugin's note history, for a [`timeline`](../docs/built-ins.md#timeline) |

Each file is self-contained, so nothing is downloaded when it loads.

## Make one

A recipe is a folder here with a `<name>.component`, its `.css` and an `index.ts`. `npm run recipes` builds it into `dist/<name>.js`. See [docs/recipes.md](../docs/recipes.md).
