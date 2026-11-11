import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Movement } from '../src/core/movement.js';
import { resize } from '../src/core/resize.js';
import { AUTO, at, forest_with_one } from './fake_tree.js';

describe('resize', () => {
    test('resizing a window grows its side of the branch', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        resize(forest, layout, top, 1, Movement.GROW | Movement.RIGHT, at(0, 0, 600, 500));

        assert.equal(top.length_left, 600);
        assert.equal(forest.requested.get(1)?.rect.width, 608);
    });
});
