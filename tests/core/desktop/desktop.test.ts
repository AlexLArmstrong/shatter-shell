import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { type Desktop, here, place_of, placement } from '../../../src/core/desktop/desktop.js';
import { FakeWindow } from '../../fakes/fake_window.js';

/** A desktop where the user is on this monitor and workspace */
function desktop_at(monitor: number, workspace: number): Desktop {
    return {
        active_monitor: () => monitorID(monitor),
        active_workspace: () => workspaceID(workspace),
        work_area: () => ({ x: 0, y: 0, width: 100, height: 100 }),
        pointer: () => [{ x: 0, y: 0, width: 1, height: 1 }, monitorID(monitor)],
        switch_to: () => {},
    };
}

describe('here and place_of', () => {
    test('are where the user or the window is', () => {
        assert.deepEqual(here(desktop_at(1, 2)), [1, 2]);

        const window = new FakeWindow(1);
        window.monitor = 1;
        window.workspace = 3;
        assert.deepEqual(place_of(window), [1, 3]);
    });

    test('take a monitor or workspace that the display server does not know as the first', () => {
        assert.deepEqual(here(desktop_at(-1, -1)), [0, 0]);
    });
});

describe('placement', () => {
    test("is a tiled window's tree, and where any other window is now", () => {
        const window = new FakeWindow(1);
        window.monitor = 1;
        window.workspace = 1;

        assert.deepEqual(placement({ monitor: monitorID(0), workspace: workspaceID(2) }, window), [0, 2]);
        assert.deepEqual(placement(null, window), [1, 1]);
    });
});
