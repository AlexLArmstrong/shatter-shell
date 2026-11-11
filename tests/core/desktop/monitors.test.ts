import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { MonitorInfo } from '../../../src/core/desktop/monitor_changes.js';
import type { Rect } from '../../../src/core/geometry/geom.js';

import { Monitors, monitors_have_areas, work_area_known } from '../../../src/core/desktop/monitors.js';

const rect = (x: number, width = 100, height = 100): Rect => ({ x, y: 0, width, height });
const info = (x: number): MonitorInfo => ({ area: rect(x), ws: rect(x) });
const monitors = (...xs: Array<number>) => new Map(xs.map((x, i) => [i, info(x)]));

describe('monitors_have_areas', () => {
    test('only when there is a monitor, and each has an area', () => {
        assert.equal(monitors_have_areas([rect(0), rect(100)]), true);
        assert.equal(monitors_have_areas([]), false);
        assert.equal(monitors_have_areas([rect(0), rect(100, 0, 100)]), false);
        assert.equal(monitors_have_areas([rect(0, 100, 0)]), false);
    });
});

describe('work_area_known', () => {
    test('not while the work area is all of the monitor', () => {
        assert.equal(work_area_known(rect(0), rect(0)), false);
        assert.equal(work_area_known(rect(0), rect(0, 100, 70)), true);
    });
});

describe('Monitors', () => {
    test('with as many monitors as before, the trees are only fitted again, without asking where windows are', () => {
        const m = new Monitors<number>(0);
        m.update(0, monitors(0), () => []);
        let asked = false;
        const now = monitors(0);

        const update = m.update(0, now, () => {
            asked = true;
            return [];
        });

        assert.deepEqual(update, { kind: 'retile' });
        assert.equal(asked, false);
        assert.equal(m.known, now);
    });

    test('when a monitor is removed, its trees go where their windows went', () => {
        const m = new Monitors<number>(0);
        m.update(0, monitors(0, 100), () => []);

        const update = m.update(0, monitors(0), () => [
            [0, 0],
            [1, 0],
        ]);

        assert.deepEqual(update, {
            kind: 'migrate',
            changes: new Map([
                [0, 0],
                [1, 0],
            ]),
        });
    });

    test('the windows of the old primary monitor follow the new primary one', () => {
        const m = new Monitors<number>(0);
        m.update(0, monitors(0, 100), () => []);

        const update = m.update(1, monitors(0, 100, 200), () => [[0, 0]]);

        assert.deepEqual(update, { kind: 'migrate', changes: new Map([[0, 1]]) });
        assert.equal(m.primary, 1);
    });

    test('plans with the monitors known now', () => {
        const m = new Monitors<number>(0);
        m.update(0, monitors(0, 100), () => []);
        const tree = { monitor: 1 };

        const plan = m.plan([tree], new Map([[1, 0]]));

        assert.equal(plan.length, 1);
        assert.equal(plan[0]?.monitor, 0);
        assert.equal(tree.monitor, 0);
    });
});
