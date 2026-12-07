import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../src/core/ids.js';
import {
    type SavedFork,
    type SavedNode,
    type SavedState,
    type SavedTree,
    first_window,
    parse_saved_state,
    prune,
    rebuild_steps,
    saved_state,
} from '../src/core/saved_state.js';

const monitor = monitorID(0);
const workspace = workspaceID(0);

const win = (window: number): SavedNode => ({ window });

function fork(id: number, left: SavedNode, right: SavedNode | null, horizontal = true, ratio = 0.5): SavedFork {
    return { id, horizontal, ratio, left, right };
}

const tree = (root: SavedFork): SavedTree => ({ monitor, workspace, root });

/** 1 beside a fork of 2 above the stack [3, 4] with 4 active */
const three_way = tree(fork(0, win(1), { fork: fork(1, win(2), { stack: [3, 4], active: 4 }, false, 0.3) }));

const state = (trees: SavedTree[], places: SavedState['places'] = []) =>
    saved_state(trees, places, [], [], [], [monitor, []]);

describe('parse_saved_state', () => {
    test('reads back what was saved', () => {
        const saved = state([three_way], [{ window: 5, fork: 1, left: false, stacked: true }]);
        assert.deepEqual(parse_saved_state(JSON.stringify(saved)), saved);
    });

    test('drops nothing, broken JSON, and states of other versions', () => {
        assert.equal(parse_saved_state(''), null);
        assert.equal(parse_saved_state('{'), null);
        assert.equal(parse_saved_state('null'), null);
        assert.equal(parse_saved_state(JSON.stringify({ ids: [], windows: [] })), null);
        assert.equal(parse_saved_state(JSON.stringify({ ...state([]), version: 0 })), null);
    });
});

describe('first_window', () => {
    test('is the leftmost window, or the first tab of a stack', () => {
        assert.equal(first_window({ fork: three_way.root }), 1);
        assert.equal(first_window({ stack: [3, 4], active: 4 }), 3);
    });
});

describe('prune', () => {
    test('keeps a state whose windows are all there', () => {
        const saved = state([three_way], [{ window: 5, fork: 1, left: true, stacked: false }]);
        assert.deepEqual(
            prune(saved, () => true),
            saved,
        );
    });

    test('a fork that lost a branch is replaced by the other branch', () => {
        const pruned = prune(state([three_way]), id => id !== 2);
        assert.deepEqual(pruned.trees, [tree(fork(0, win(1), { stack: [3, 4], active: 4 }))]);
    });

    test('the root fork keeps its id, and moves its right branch left', () => {
        const pruned = prune(state([three_way]), id => id !== 1);
        assert.deepEqual(pruned.trees, [
            tree(fork(0, { fork: fork(1, win(2), { stack: [3, 4], active: 4 }, false, 0.3) }, null)),
        ]);
    });

    test('a stack keeps the tabs that are left, and picks the first if its active one went', () => {
        const pruned = prune(state([three_way]), id => id !== 4);
        assert.deepEqual(pruned.trees[0]!.root.right, { fork: fork(1, win(2), { stack: [3], active: 3 }, false, 0.3) });
    });

    test('a tree without windows goes', () => {
        const lone = tree(fork(7, win(9), null));
        assert.deepEqual(prune(state([three_way, lone]), id => id !== 9).trees, [three_way]);
    });

    test('places of forks that went are dropped', () => {
        const places = [
            { window: 5, fork: 0, left: true, stacked: false },
            { window: 6, fork: 1, left: false, stacked: true },
        ];
        assert.deepEqual(prune(state([three_way], places), id => id !== 2).places, [places[0]]);
    });
});

describe('rebuild_steps', () => {
    test('a lone window only starts its tree', () => {
        assert.deepEqual(rebuild_steps(tree(fork(0, win(1), null))), [{ kind: 'start', window: 1, fork: 0 }]);
    });

    test('splits each fork before building its branches, always onto a window on its own', () => {
        assert.deepEqual(rebuild_steps(three_way), [
            { kind: 'start', window: 1, fork: 0 },
            { kind: 'split', onto: 1, window: 2, fork: 0, horizontal: true, ratio: 0.5 },
            { kind: 'split', onto: 2, window: 3, fork: 1, horizontal: false, ratio: 0.3 },
            { kind: 'stack', onto: 3, windows: [4], active: 4 },
        ]);
    });

    test('builds a left branch around the window that its parent split', () => {
        const nested = tree(fork(0, { fork: fork(1, win(1), win(2), false) }, win(3)));
        assert.deepEqual(rebuild_steps(nested), [
            { kind: 'start', window: 1, fork: 0 },
            { kind: 'split', onto: 1, window: 3, fork: 0, horizontal: true, ratio: 0.5 },
            { kind: 'split', onto: 1, window: 2, fork: 1, horizontal: false, ratio: 0.5 },
        ]);
    });

    test('keeps a stack of one window a stack', () => {
        assert.deepEqual(rebuild_steps(tree(fork(0, { stack: [1], active: 1 }, null))), [
            { kind: 'start', window: 1, fork: 0 },
            { kind: 'stack', onto: 1, windows: [], active: 1 },
        ]);
    });
});
