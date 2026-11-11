import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Movement } from '../../../src/core/geometry/movement.js';
import { Orientation } from '../../../src/core/tree/orientation.js';
import { resize } from '../../../src/core/tree/resize.js';
import { AUTO, at, forest_with_one } from '../../fakes/fake_tree.js';

describe('resize', () => {
    test('resizing a window grows its side of the branch', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        resize(forest, layout, top, 1, Movement.GROW | Movement.RIGHT, at(0, 0, 600, 500));

        assert.equal(top.length_left, 600);
        assert.equal(forest.requested.get(1)?.rect.width, 608);
    });

    /** A top branch of windows 1 and 2, 1000×1000, split at 500, turned `orientation` */
    function split(orientation: Orientation) {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        top.set_area(at(0, 0, 1000, 1000));
        top.orientation = orientation;
        top.set_ratio(500);
        const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });
        return { forest, top, layout };
    }

    const { GROW, SHRINK, LEFT, RIGHT, UP, DOWN } = Movement;

    /** Where the split of a top branch is after resizing `window` by `movement` to a frame `length` long */
    function after(orientation: Orientation, window: number, movement: Movement, length: number): number {
        const { forest, top, layout } = split(orientation);
        const rect = orientation === Orientation.HORIZONTAL ? at(0, 0, length, 1000) : at(0, 0, 1000, length);
        resize(forest, layout, top, window, movement, rect);
        return top.length_left;
    }

    test("the split follows the edge of a window that's on it, as it grows or shrinks", () => {
        for (const orientation of [Orientation.HORIZONTAL, Orientation.VERTICAL]) {
            const [toward, back] = orientation === Orientation.HORIZONTAL ? [RIGHT, LEFT] : [DOWN, UP];
            // The window on the left or top: its right or bottom edge is on the split
            assert.equal(after(orientation, 1, GROW | toward, 600), 600);
            assert.equal(after(orientation, 1, SHRINK | back, 400), 400);
            // The window on the right or bottom: its left or top edge is on the split
            assert.equal(after(orientation, 2, GROW | back, 600), 400);
            assert.equal(after(orientation, 2, SHRINK | toward, 400), 600);
        }
    });

    test("an edge that's not on the split, or a movement across it, doesn't move the split of a lone tree", () => {
        for (const orientation of [Orientation.HORIZONTAL, Orientation.VERTICAL]) {
            const [toward, back] = orientation === Orientation.HORIZONTAL ? [RIGHT, LEFT] : [DOWN, UP];
            const across = orientation === Orientation.HORIZONTAL ? DOWN : RIGHT;
            assert.equal(after(orientation, 1, GROW | back, 600), 500);
            assert.equal(after(orientation, 1, SHRINK | toward, 400), 500);
            assert.equal(after(orientation, 2, GROW | toward, 600), 500);
            assert.equal(after(orientation, 2, SHRINK | back, 400), 500);
            assert.equal(after(orientation, 1, GROW | across, 600), 500);
        }
    });
});
