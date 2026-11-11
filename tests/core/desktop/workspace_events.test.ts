import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { analyze, type TreeState } from '../../../src/core/desktop/workspace_events.js';

/** Workspaces are named after the index they were created at */
type Tree = TreeState<string, string, string>;

/** A tree on workspace `index`, with windows on these workspace indices */
function tree(branch: string, index: number, windows: Array<[string, number]>): Tree {
    return {
        branch,
        index,
        windows: windows.map(([window, at]) => ({ window, index: at, workspace: at === -1 ? 'gone' : `ws${at}` })),
    };
}

describe('analyze', () => {
    test("nothing happened when every window is on its tree's workspace", () => {
        assert.deepEqual(
            analyze([
                tree('A', 0, [
                    ['a1', 0],
                    ['a2', 0],
                ]),
                tree('B', 1, [['b1', 1]]),
            ]),
            [],
        );
    });

    test('a window on another workspace than its tree moved on its own', () => {
        assert.deepEqual(
            analyze([
                tree('A', 0, [
                    ['a1', 0],
                    ['a2', 2],
                ]),
            ]),
            [{ kind: 'window_moved', window: 'a2' }],
        );
    });

    test('a tree with one window one workspace on also fits an insert, which is taken', () => {
        // The window left behind on the tree's workspace counts as the dropped one
        assert.deepEqual(
            analyze([
                tree('A', 0, [
                    ['a1', 0],
                    ['a2', 1],
                ]),
            ]),
            [
                { kind: 'inserted', trees: [['A', 1]] },
                { kind: 'window_moved', window: 'a1' },
            ],
        );
    });

    describe('removed', () => {
        test('a tree whose workspace is gone, with every window on one other workspace', () => {
            assert.deepEqual(
                analyze([
                    tree('A', -1, [
                        ['a1', 0],
                        ['a2', 0],
                    ]),
                ]),
                [{ kind: 'removed', branch: 'A', to: 'ws0' }],
            );
        });

        test('nothing yet while its windows are still on the removed workspace', () => {
            assert.deepEqual(analyze([tree('A', -1, [['a1', -1]])]), []);
        });

        test('not when its windows are on different workspaces', () => {
            const events = analyze([
                tree('A', -1, [
                    ['a1', 0],
                    ['a2', 1],
                ]),
            ]);
            assert.equal(
                events.some(event => event.kind === 'removed'),
                false,
            );
        });
    });

    describe('inserted', () => {
        test('trees from the drop on move on by one, keeping their layouts', () => {
            const trees = [
                tree('A', 0, [['a1', 0]]),
                tree('B', 1, [
                    ['b1', 2],
                    ['b2', 2],
                ]),
                tree('C', 2, [['c1', 3]]),
            ];
            assert.deepEqual(analyze(trees), [
                {
                    kind: 'inserted',
                    trees: [
                        ['B', 2],
                        ['C', 3],
                    ],
                },
            ]);
        });

        test('the dropped window, on the freed workspace, moved on its own', () => {
            const trees = [
                tree('A', 0, [
                    ['a1', 0],
                    ['dropped', 1],
                ]),
                tree('B', 1, [['b1', 2]]),
            ];
            assert.deepEqual(analyze(trees), [
                { kind: 'inserted', trees: [['B', 2]] },
                { kind: 'window_moved', window: 'dropped' },
            ]);
        });

        test('not when windows of more than one tree are on the freed workspace', () => {
            const trees = [
                tree('A', 0, [
                    ['a1', 0],
                    ['a2', 1],
                ]),
                tree('B', 0, [
                    ['b1', 0],
                    ['b2', 1],
                ]),
                tree('C', 1, [['c1', 2]]),
            ];
            const events = analyze(trees);
            assert.equal(
                events.some(event => event.kind === 'inserted'),
                false,
            );
        });

        test('not when a tree after the drop stayed', () => {
            const trees = [tree('A', 0, [['a1', 1]]), tree('B', 1, [['b1', 1]])];
            const events = analyze(trees);
            assert.equal(
                events.some(event => event.kind === 'inserted'),
                false,
            );
        });
    });
});
