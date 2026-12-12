import { test } from 'node:test';
import { strict as assert } from 'assert';
import { loadedSettings } from '../src/settings';

test('a fresh install loads every setting at its default', () => {
    assert.deepEqual(loadedSettings(null), { defaultContainerMargin: 6, componentsFolder: '', trustScripts: false });
});

test('0.6.0 settings carry script trust from enableJsExecution and drop the rest', () => {
    const saved = JSON.parse(
        '{"componentStates":{"clock":true},"componentSettings":{},"componentReferences":{},"groupStates":{},"defaultContainerMargin":10,"enableAutoComplete":false,"autoCompleteOpenModal":false,"modalArgSuggest":true,"enableJsExecution":true}',
    );
    assert.deepEqual(loadedSettings(saved), { defaultContainerMargin: 10, componentsFolder: '', trustScripts: true });
});

test('settings of a build after 0.6.0 carry script trust from componentStates.ojs and drop the rest', () => {
    const saved = JSON.parse(
        '{"componentStates":{"clock":true,"ojs":true},"componentSettings":{},"groupStates":{},"defaultContainerMargin":6,"enableAutoComplete":false,"autoCompleteOpenModal":false,"modalArgSuggest":true,"componentsFolder":"Scripts/components"}',
    );
    assert.deepEqual(loadedSettings(saved), {
        defaultContainerMargin: 6,
        componentsFolder: 'Scripts/components',
        trustScripts: true,
    });
});

test('a saved trustScripts wins over the earlier switches', () => {
    const saved = JSON.parse('{"trustScripts":false,"componentStates":{"ojs":true},"enableJsExecution":true}');
    assert.equal(loadedSettings(saved).trustScripts, false);
});
