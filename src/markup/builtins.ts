import sources from 'builtin-sources';
import { Package } from './package';
import { commit } from './standard/commit';
import { reminders } from './standard/reminders';
import { time } from './standard/time';
import { values } from './standard/values';
import { flyout } from './view/flyout';

export const standard: Package = {
    namespace: 'std',
    functions: { ...time, ...values, ...reminders },
    commands: { commit },
    elements: { flyout },
    sources,
};
