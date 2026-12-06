import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
    stack_activate,
    stack_insert,
    stack_move_left,
    stack_move_right,
    stack_remove,
    stack_replace,
    tab_beside,
} from '../../../src/core/tree/leaf.js';
import { Node, type NodeLeaf } from '../../../src/core/tree/node.js';
import { FakeTabBar } from '../../fakes/fake_tree.js';

/** A tabbed leaf of these windows, with the first one active, drawn by a fake tab bar */
function stack_of(...windows: Array<number>): NodeLeaf {
    const leaf = Node.window(windows[0]!).inner;
    leaf.tabbed = true;
    leaf.entities = [...windows];
    leaf.bar = new FakeTabBar();
    return leaf;
}

/** How often a leaf was drawn again */
const updates = (leaf: NodeLeaf) => (leaf.bar instanceof FakeTabBar ? leaf.bar.updates : 0);

describe('the stack functions', () => {
    test('insert adds at either end, and draws the stack again', () => {
        const leaf = stack_of(1, 2);
        stack_insert(leaf, 3, true);
        stack_insert(leaf, 0, false);
        assert.deepEqual(leaf.entities, [0, 1, 2, 3]);
        assert.equal(updates(leaf), 2);
    });

    test('activate shows a window of the stack and remembers the one before', () => {
        const leaf = stack_of(1, 2);
        stack_activate(leaf, 2);
        assert.equal(leaf.active, 2);
        assert.equal(leaf.prev_active, 1);

        stack_activate(leaf, 9);
        assert.equal(leaf.active, 2);
        assert.equal(updates(leaf), 1);
    });

    test('removing the active window shows the one before it, if it is still there', () => {
        const leaf = stack_of(1, 2, 3);
        stack_activate(leaf, 3);
        assert.equal(stack_remove(leaf, 3), 2);
        assert.deepEqual(leaf.entities, [1, 2]);
        assert.equal(leaf.active, 1);
        assert.equal(leaf.prev_active, null);
    });

    test('otherwise the window that takes its place', () => {
        const leaf = stack_of(1, 2, 3);
        stack_remove(leaf, 1);
        assert.equal(leaf.active, 2);

        const last = stack_of(1, 2);
        stack_activate(last, 2);
        last.prev_active = null;
        stack_remove(last, 2);
        assert.equal(last.active, 1);
    });

    test('removing a window that is not there changes nothing', () => {
        const leaf = stack_of(1);
        assert.equal(stack_remove(leaf, 9), null);
        assert.equal(updates(leaf), 0);
    });

    test('replace puts another window in its place, active if it was', () => {
        const leaf = stack_of(1, 2);
        stack_replace(leaf, 1, 7);
        assert.deepEqual(leaf.entities, [7, 2]);
        assert.equal(leaf.active, 7);
    });

    test('moving left and right swaps with the neighbour, and removes the window at the end', () => {
        const leaf = stack_of(1, 2, 3);
        assert.equal(stack_move_left(leaf, 2), true);
        assert.deepEqual(leaf.entities, [2, 1, 3]);
        assert.equal(stack_move_right(leaf, 1), true);
        assert.deepEqual(leaf.entities, [2, 3, 1]);

        assert.equal(stack_move_right(leaf, 1), false);
        assert.deepEqual(leaf.entities, [2, 3]);
        assert.equal(stack_move_left(leaf, 2), false);
        assert.deepEqual(leaf.entities, [3]);
    });
});

describe('tab_beside', () => {
    test('is the tab left or right of the active one, or none at that end', () => {
        const leaf = stack_of(1, 2, 3);
        stack_activate(leaf, 2);

        assert.equal(tab_beside(leaf, false), 1);
        assert.equal(tab_beside(leaf, true), 3);

        stack_activate(leaf, 3);
        assert.equal(tab_beside(leaf, true), null);
    });
});
