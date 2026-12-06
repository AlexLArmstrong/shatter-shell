import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Node, type NodeLeaf } from '../../../src/core/tree/node.js';

/** A tabbed leaf of these windows, with the first one active */
function stack_of(...windows: Array<number>): NodeLeaf {
    const leaf = Node.window(windows[0]!).inner;
    leaf.tabbed = true;
    leaf.entities = [...windows];
    return leaf;
}

describe('Node', () => {
    test('a window is a leaf of one window, without tabs', () => {
        const leaf = Node.window(1);
        assert.equal(leaf.is_leaf(), true);
        assert.equal(leaf.has(1), true);
        assert.equal(leaf.has(2), false);
        assert.equal(leaf.is_in_stack(1), false);
        assert.equal(leaf.lone_window(), 1);
    });

    test('a tabbed leaf holds its windows in a stack, and has no lone window', () => {
        const leaf = new Node(stack_of(1, 2));
        assert.equal(leaf.is_in_stack(2), true);
        assert.equal(leaf.lone_window(), null);
    });
});
