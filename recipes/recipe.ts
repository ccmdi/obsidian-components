import type { App } from 'obsidian';
import type { Capabilities } from '../src/markup/package';

/** What the components folder hands a recipe. */
export interface Host {
    app: App;
}
/** A recipe gives back its JS capabilities; the build installs them with its folder's markup and stylesheets, under the folder's name. */
export type Recipe = (host: Host) => Capabilities;
