# CLAUDE.md

Components is an Obsidian plugin: components written as markup in `component` code blocks, in notes and in a sidebar. [docs/components.md](docs/components.md) describes the language as a user writes it.

## Layout

| Path | |
|---|---|
| `src/main.ts` | plugin entry: settings, the composed host, the sidebar view, the components folder's packages |
| `src/settings.ts` | the three settings and their tab |
| `src/markup/authoring/` | tokenizer, parser and compiler of markup into terms |
| `src/markup/kernel/` | resources, cells, mounts and lifetimes, free of Obsidian and the DOM |
| `src/markup/view/` | evaluation into a model, reconciliation into the DOM, the registry |
| `src/markup/standard/` | the `std` package: pure functions and resources |
| `src/markup/adapters/obsidian/` | the `obsidian` package and everything else that touches Obsidian (Bases feeds, dialogs, scripts, the sidebar) |
| `src/markup/compositions/` | the built-in components, as `.component` and `.css` |
| `recipes/<name>/` | packages too specific to ship; built to `recipes/dist/<name>.js` |
| `tests/` | unit tests; `tests/e2e/` drives a live Obsidian |

## Rules

- **Obsidian only in the adapters.** The kernel, view and authoring layers never import `obsidian`.
- **Generic in core, specific in recipes.** A component that only fits one kind of vault goes in `recipes/` as a package.
- **One render per change.** A block redraws when a resource it read publishes; no timers or listeners that redraw on their own.
- **Ownership.** Everything a render creates belongs to a `Lifetime` and goes with it.

## Commands

```bash
npm run dev        # watch build
npm run build      # typecheck and production build
npm test           # unit tests
npm run recipes    # build recipes/dist
npm run e2e:shots  # capture <tag> | diff <a> <b>: screenshots of every note with a block, and the sidebar
npm run e2e:shift  # layout shift of every note with a block
npm run e2e:startup
```

The e2e scripts need `OBSIDIAN_E2E_VAULT` set to a throwaway vault's path, and Obsidian started with `--remote-debugging-port` (18343 by default, or `OBSIDIAN_E2E_PORT`). They refuse to run against any other vault.
