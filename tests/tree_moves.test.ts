import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../src/core/common/ids.js';
import { type TreePlace, plan_tree_moves } from '../src/core/tree_moves.js';

const tree = (workspace: number, window_workspaces: number[], monitor = 0): TreePlace => ({
    monitor: monitorID(monitor),
    workspace: workspaceID(workspace),
    window_workspaces: window_workspaces.map(workspaceID),
});

const moves = (...trees: TreePlace[]) => {
    const planned = plan_tree_moves(trees);
    return trees.map(tree => planned.get(tree) ?? tree.workspace);
};

describe('plan_tree_moves', () => {
    test('leaves trees alone whose windows did not move', () => {
        assert.deepEqual(moves(tree(0, [0, 0]), tree(1, [1]), tree(2, [])), [0, 1, 2]);
    });

    test('moves every tree after an inserted workspace', () => {
        assert.deepEqual(moves(tree(0, [1, 1]), tree(1, [2]), tree(2, [3, 3])), [1, 2, 3]);
    });

    test('moves every tree after a removed workspace', () => {
        assert.deepEqual(moves(tree(1, [0]), tree(3, [2]), tree(2, [1])), [0, 2, 1]);
    });

    test('swaps trees', () => {
        assert.deepEqual(moves(tree(0, [1]), tree(1, [0])), [1, 0]);
    });

    test('follows most of the windows', () => {
        assert.deepEqual(moves(tree(0, [0, 1, 1])), [1]);
        assert.deepEqual(moves(tree(0, [0, 0, 1])), [0]);
        assert.deepEqual(moves(tree(0, [1, 0])), [0]);
    });

    test('stays if the other workspace has a tree', () => {
        assert.deepEqual(moves(tree(0, [1]), tree(1, [1])), [0, 1]);
    });

    test('stays if a tree in its way has to stay', () => {
        assert.deepEqual(moves(tree(0, [1, 1, 0]), tree(1, [2, 2, 1]), tree(2, [2])), [0, 1, 2]);
    });

    test('takes the place of a tree whose windows went to another one', () => {
        assert.deepEqual(moves(tree(0, [0]), tree(1, [0]), tree(2, [1])), [0, 1, 1]);
    });

    test('keeps monitors apart', () => {
        assert.deepEqual(moves(tree(0, [1], 0), tree(1, [1], 1)), [1, 1]);
    });
});
