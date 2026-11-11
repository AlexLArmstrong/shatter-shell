import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Rect } from '../../../src/core/geometry/geom.js';

import {
    grid_cell,
    grid_change,
    grid_move_cells,
    grid_resize_cells,
    nearest_monitor,
    resize_step,
    resize_steps,
    window_or_monitor,
} from '../../../src/core/geometry/grid.js';
import { Direction } from '../../../src/core/tree/placement.js';

const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

describe('grid_cell', () => {
    test('is a column wide and a row high, in whole pixels', () => {
        assert.deepEqual(grid_cell(at(0, 0, 1000, 600), 300, 250), at(0, 0, 333, 300));
    });

    test('is halved across an ultrawide monitor, and down a rotated one', () => {
        assert.deepEqual(grid_cell(at(0, 0, 3440, 1000), 344, 100), at(0, 0, 172, 100));
        assert.deepEqual(grid_cell(at(0, 0, 1000, 3440), 100, 344), at(0, 0, 100, 172));
    });
});

describe('grid_change', () => {
    const cell = at(0, 0, 100, 100);
    const monitors = [at(0, 0, 1000, 1000), at(1000, 0, 1000, 800)];

    test('moves and resizes by whole cells, snapped to the grid', () => {
        assert.deepEqual(grid_change(at(10, 20, 190, 120), cell, [1, 0, 1, 0], monitors), at(100, 0, 300, 100));
    });

    test('is at least one cell big', () => {
        assert.deepEqual(grid_change(at(0, 0, 100, 100), cell, [0, 0, -1, -1], monitors), at(0, 0, 100, 100));
    });

    test('is nothing when it would leave the monitors it overlaps, or overlap none', () => {
        assert.equal(grid_change(at(0, 0, 100, 100), cell, [-1, 0, 0, 0], monitors), null);
        assert.equal(grid_change(at(5000, 0, 100, 100), cell, [0, 0, 0, 0], monitors), null);
        // Across both monitors, it must stay above the lower bottom of the two
        assert.equal(grid_change(at(900, 700, 200, 100), cell, [0, 1, 0, 0], monitors), null);
    });
});

describe('nearest_monitor', () => {
    const from = at(1000, 0, 1000, 1000);

    test('is the nearest one that way, leaving out those the other way', () => {
        const others: Array<[string, Rect]> = [
            ['left', at(0, 0, 1000, 1000)],
            ['right', at(2000, 0, 1000, 1000)],
            ['far right', at(3000, 0, 1000, 1000)],
        ];
        assert.equal(nearest_monitor(from, Direction.Right, others)?.[0], 'right');
        assert.equal(nearest_monitor(from, Direction.Left, others)?.[0], 'left');
        assert.equal(nearest_monitor(from, Direction.Left, others.slice(1)), null);
    });
});

describe('window_or_monitor', () => {
    const next = { window: 'w', monitor: 1, rect: at(1500, 0, 100, 100) };

    test('the monitor when there is no next window', () => {
        assert.equal(window_or_monitor(null, 0, [1, at(1000, 0, 1000, 1000)]), 1);
        assert.equal(window_or_monitor(null, 0, null), null);
    });

    test('the window on the same monitor, or within the next one', () => {
        assert.equal(window_or_monitor({ ...next, monitor: 0 }, 0, [1, at(1000, 0, 1000, 1000)]), 'w');
        assert.equal(window_or_monitor(next, 0, [1, at(1000, 0, 1000, 1000)]), 'w');
    });

    test('the next monitor, when the window lies beyond it', () => {
        assert.equal(window_or_monitor({ ...next, rect: at(2500, 0, 100, 100) }, 0, [1, at(1000, 0, 1000, 1000)]), 1);
    });
});

describe('resize steps', () => {
    test('push one edge, then pull the other along, by 64 pixels', () => {
        const [first, second] = resize_steps(Direction.Right);
        assert.deepEqual(first, at(0, 0, 64, 0));
        assert.deepEqual(second, at(-64, 0, 64, 0));
    });

    test('stay within the area, taking what it cuts off the left or top edge off the size too', () => {
        const area = at(0, 0, 1000, 1000);
        assert.deepEqual(resize_step(at(100, 100, 200, 200), at(0, 0, 64, 0), area), at(100, 100, 264, 200));
        assert.deepEqual(resize_step(at(10, 100, 200, 200), at(-64, 0, 64, 0), area), at(0, 100, 156, 200));
        assert.deepEqual(resize_step(at(900, 100, 100, 200), at(0, 0, 64, 0), area), at(900, 100, 100, 200));
    });
});

describe('grid_move_cells and grid_resize_cells', () => {
    test('move one cell that way, and grow down and right or shrink up and left', () => {
        assert.deepEqual(grid_move_cells(Direction.Left), [-1, 0, 0, 0]);
        assert.deepEqual(grid_move_cells(Direction.Down), [0, 1, 0, 0]);
        assert.deepEqual(grid_resize_cells(Direction.Right), [0, 0, 1, 0]);
        assert.deepEqual(grid_resize_cells(Direction.Up), [0, 0, 0, -1]);
    });
});
