# Making a recipe

A recipe is a folder in [`recipes/`](../recipes) that builds into one `.js` file. People drop that file into their vault's components folder and get its components.

The folder is a package: markup for the components, CSS for their looks, and a little TypeScript for anything markup can't do on its own. Everything installs under one namespace, the folder's name.

```
recipes/discord/
  discord.component   the components, in markup
  discord.css         their styles
  index.ts            functions, resources and commands the markup uses
  lanyard.ts          anything else index.ts needs
recipes/dist/discord.js   what people copy into their vault
```

[`gym/`](../recipes/gym), [`github/`](../recipes/github) and [`discord/`](../recipes/discord) are the examples to copy from.

## The markup

`<name>.component` holds `Component` definitions, written like the built-ins in [`src/markup/compositions/`](../src/markup/compositions). Inside the package, refer to your own components, functions and resources by their short names. In a note, they're called with the namespace:

````
```component
<discord:status userId="123"/>
```
````

Any `.css` file in the folder ships with it.

## index.ts

`index.ts` default-exports a `Recipe` (see [`recipe.ts`](../recipes/recipe.ts)): a function that gets `{ app }` and returns what the markup needs from code.

```ts
import type { Recipe } from '../recipe';

const recipe: Recipe = () => ({
    functions: {
        elapsed: { parameters: ['start', 'now'], invoke: ({ start, now }) => elapsed(Number(start), Number(now)) },
    },
    resources: { presence },
});
export default recipe;
```

- **functions** are pure, called in braces: `{elapsed(activity.start, now)}`.
- **resources** are live reads, used with `<Read name="x" from="presence" userId={args.userId}/>`. A resource publishes a new answer whenever what it reads changes.
- **commands** run on `<Invoke command="..."/>` inside an `On`.
- **elements** make a DOM node the markup can't, like a canvas a library draws into.

Leave out what you don't need. The gym recipe only adds one function.

For anything over the network, [`remote.ts`](../recipes/remote.ts) gives a polled read through Obsidian's `requestUrl` (GitHub uses it).

## Build

```
npm run recipes
```

This writes `recipes/dist/<name>.js`. npm packages and anything imported from `src/markup/` get bundled in, so the file works offline; `obsidian` is the module the plugin hands the file when it loads it. Every folder in `recipes/` must be a package: an `index.ts` and a `<name>.component`.
