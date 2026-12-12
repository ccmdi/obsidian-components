import { App, Modal, Notice, Setting } from 'obsidian';
import { CatalogArg, CatalogEntry, writable } from '../../view/catalog';
import { Command } from '../../view/registry';
import { suggestFor } from './suggest';

interface Dialog {
    open(): void;
    close(): void;
    onClose(): void;
}
export interface FormOptions {
    submitText: string;
    initialArgs: Record<string, string>;
    onSubmit(args: Record<string, string>): void;
}
/** The modal classes the dialogs open: the arguments form, the confirmation, and a picker of titled, described choices. */
export interface Modals {
    form: new (app: App, name: string, args: CatalogArg[], options: FormOptions) => Dialog;
    confirm: new (app: App, message: string, onConfirm: () => void) => Dialog;
    pick: new (app: App, title: string, choices: Choice[], onPick: (choice: Choice) => void) => Dialog;
}
export interface Choice {
    title: string;
    description: string | null;
}

/** A dialog's answer: what its callback is given, else `dismissed` once it closes without one. */
function answer<T>(open: (settle: (value: T) => void) => Dialog, dismissed: T): Promise<T> {
    return new Promise(resolve => {
        const dialog = open(resolve),
            closed = dialog.onClose.bind(dialog);
        dialog.onClose = () => {
            closed();
            queueMicrotask(() => resolve(dismissed));
        };
        dialog.open();
    });
}

/** Text typed into the form as the value its argument's type holds; an empty field leaves the argument out. */
function typed(arg: CatalogArg, text: string): unknown {
    if (arg.type === 'string' || arg.type === 'any') return text;
    if (arg.type === 'number') {
        const number = Number(text.trim());
        if (!Number.isFinite(number)) throw new Error(`${arg.name} requires a number, not ${text}`);
        return number;
    }
    if (['true', 'false'].includes(text.trim())) return text.trim() === 'true';
    throw new Error(`${arg.name} requires true or false, not ${text}`);
}

/** A choice among titled, described options, the first to be picked; null when dismissed. */
export const pickOne = <T extends Choice>(app: App, modals: Modals, title: string, choices: T[]) =>
    answer<T | null>(settle => new modals.pick(app, title, choices, choice => settle(choice as T)), null);

/**
 * A definition's arguments edited in the arguments form, a text field for each one a person can write: the record they make, values typed by their
 * arguments and the arguments the form does not show kept as they were; null when dismissed. A definition that requires an argument the form cannot
 * fill, and that the values do not hold, has no form.
 */
export async function editArguments(
    app: App,
    modals: Modals,
    definition: CatalogEntry,
    values: Record<string, unknown>,
    submit: string,
): Promise<Record<string, unknown> | null> {
    const shown = definition.args.filter(writable);
    const unfilled = definition.args.filter(arg => arg.required && !writable(arg) && values[arg.name] === undefined);
    if (unfilled.length)
        throw new Error(`${definition.title} needs ${unfilled.map(arg => arg.name).join(', ')}, which the form cannot fill`);
    const initialArgs = Object.fromEntries(
        shown.filter(arg => values[arg.name] != null).map(arg => [arg.name, String(values[arg.name])]),
    );
    const entered = await answer<Record<string, string> | null>(
        settle => new modals.form(app, definition.title, shown, { submitText: submit, initialArgs, onSubmit: settle }),
        null,
    );
    if (!entered) return null;
    for (const name of Object.keys(entered))
        if (!shown.some(arg => arg.name === name)) throw new Error(`${definition.name} takes no argument ${name}`);
    const kept = Object.fromEntries(Object.entries(values).filter(([name]) => !shown.some(arg => arg.name === name)));
    return {
        ...kept,
        ...Object.fromEntries(
            shown.filter(arg => entered[arg.name]?.trim()).map(arg => [arg.name, typed(arg, entered[arg.name])]),
        ),
    };
}

/** Whether a person confirms a message; false when dismissed. */
export const confirmed = (app: App, modals: Modals, message: string) =>
    answer<boolean>(settle => new modals.confirm(app, message, () => settle(true)), false);

/** The dialogs as commands markup invokes, each answering what its dialog does. */
export function dialogCommands(app: App, modals: Modals): Record<string, Command> {
    return {
        pick: ({ title, items }) => {
            if (!Array.isArray(items)) throw new Error('pick requires a list of items');
            return pickOne(app, modals, String(title ?? ''), items as Choice[]);
        },
        editArgs: ({ definition, values, submit }) => {
            if (!definition || typeof definition !== 'object' || !Array.isArray((definition as CatalogEntry).args))
                throw new Error('editArgs requires a catalog definition');
            return editArguments(
                app,
                modals,
                definition as CatalogEntry,
                (values ?? {}) as Record<string, unknown>,
                String(submit ?? 'Update'),
            );
        },
        confirm: ({ message }) => confirmed(app, modals, String(message ?? '')),
    };
}

/** One-field input modal; resolves the entered value, or null on cancel. */
export function promptValue(
    app: App,
    opts: { title: string; initial?: string; placeholder?: string },
): Promise<string | null> {
    return new Promise(resolve => {
        let settled = false;
        const modal = new (class extends Modal {
            onOpen() {
                this.titleEl.setText(opts.title);
                const input = this.contentEl.createEl('input', {
                    cls: 'c-prompt-input',
                    attr: { type: 'text', placeholder: opts.placeholder ?? '' },
                });
                input.value = opts.initial ?? '';
                input.select();
                input.focus();
                input.addEventListener('keydown', e => {
                    if (e.key === 'Enter') {
                        settled = true;
                        resolve(input.value);
                        this.close();
                    } else if (e.key === 'Escape') {
                        this.close();
                    }
                });
            }
            onClose() {
                if (!settled) resolve(null);
                this.contentEl.empty();
            }
        })(app);
        modal.open();
    });
}

/** A word in camel case as the start of a sentence, acronyms kept: `showHTMLTitle` reads "Show HTML title". */
function sentence(name: string): string {
    const words = name
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .split(' ');
    return words
        .map((word, i) =>
            word === word.toUpperCase() && word.length > 1
                ? word
                : i === 0
                  ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
                  : word.toLowerCase(),
        )
        .join(' ');
}

/**
 * The arguments form: a text field per argument, its default as the placeholder, its description under its name and a mark on a required one, submitted
 * with Enter or its button.
 */
export class ArgumentsModal extends Modal {
    private values: Record<string, string>;
    constructor(
        app: App,
        private name: string,
        private args: CatalogArg[],
        private options: FormOptions,
    ) {
        super(app);
        this.values = { ...options.initialArgs };
    }
    onOpen(): void {
        this.titleEl.setText(`Configure ${this.name}`);
        this.contentEl.empty();
        this.contentEl.addClass('component-args-modal');
        this.scope.register([], 'Enter', event => {
            if (document.querySelector('.suggestion-container')) return;
            event.preventDefault();
            this.submit();
        });
        const form = this.contentEl.createDiv({ cls: 'component-args-form-content' });
        for (const arg of this.args) {
            const setting = new Setting(form).setName(sentence(arg.name)).addText(text => {
                text.setPlaceholder(arg.default !== undefined ? String(arg.default) : `Enter ${arg.name}...`)
                    .setValue(this.values[arg.name] ?? '')
                    .onChange(value => {
                        this.values[arg.name] = value;
                    });
                suggestFor(this.app, arg.name, text.inputEl);
            });
            if (arg.description) setting.setDesc(arg.description);
            if (arg.required) setting.nameEl.createSpan({ text: ' *', cls: 'mod-warning' });
        }
        if (!this.args.length) form.createEl('p', { text: 'This component has no configurable arguments.' });
        const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
        buttons.createEl('button', { text: this.options.submitText, cls: 'mod-cta' }).onclick = () => this.submit();
        buttons.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    }
    private submit(): void {
        const missing = this.args.filter(arg => arg.required && !this.values[arg.name]?.trim()).map(arg => arg.name);
        if (missing.length) {
            new Notice(`Missing required arguments: ${missing.join(', ')}`);
            return;
        }
        this.close();
        this.options.onSubmit(this.values);
    }
    onClose(): void {
        this.contentEl.empty();
    }
}

export class ConfirmationModal extends Modal {
    constructor(
        app: App,
        private message: string,
        private onConfirm: () => void,
    ) {
        super(app);
    }
    onOpen(): void {
        this.contentEl.addClass('confirmation-modal');
        this.contentEl.createEl('h2', { text: 'Confirm Action' });
        this.contentEl.createEl('p', { text: this.message });
        const confirm = this.contentEl
            .createDiv({ cls: 'modal-button-container' })
            .createEl('button', { text: 'Confirm', cls: 'mod-cta' });
        confirm.addEventListener('click', () => {
            this.close();
            this.onConfirm();
        });
    }
    onClose(): void {
        this.contentEl.empty();
    }
}

/** A picker of choices: each choice its title over its description, clicked to pick it. */
export class PickModal extends Modal {
    constructor(
        app: App,
        private title: string,
        private choices: Choice[],
        private onPick: (choice: Choice) => void,
    ) {
        super(app);
    }
    onOpen(): void {
        this.titleEl.setText(this.title);
        this.contentEl.empty();
        this.choices.forEach(choice => {
            const option = this.contentEl.createEl('div', { cls: 'clickable-icon' });
            option.createEl('div', { text: choice.title, cls: 'nav-file-title-content' });
            option.createEl('div', { text: choice.description || '', cls: 'nav-file-tag' });
            option.addEventListener('click', () => {
                this.close();
                this.onPick(choice);
            });
        });
    }
    onClose(): void {
        this.contentEl.empty();
    }
}
