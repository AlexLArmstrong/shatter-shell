import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { Forest } from '../../../src/core/tree/forest.js';
import { NodeKind } from '../../../src/core/tree/node.js';
import { Orientation } from '../../../src/core/tree/orientation.js';
import { Direction } from '../../../src/core/tree/placement.js';
import * as Tabs from '../../../src/core/tree/tabs.js';
import { AUTO, at, env_of, FakeTabBar, forest_with_one } from '../../fakes/fake_tree.js';

describe('Tabs', () => {
    describe('tabs', () => {
        const layout = (forest: Forest) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });

        test('toggling a lone window gives its leaf tabs and a tab bar', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const bars: Array<FakeTabBar> = [];

            Tabs.unstack(forest, layout(forest), top, 1, true, () => {
                const bar = new FakeTabBar();
                bars.push(bar);
                return bar;
            });

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.LEAF);
            assert.equal(leaf.tabbed, true);
            assert.equal(leaf.bar, bars[0]);
            assert.equal(forest.requested.get(1)?.rect.y, 20);
        });

        test('toggling a stack of only that window takes its tabs and tab bar', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const bar = new FakeTabBar();
            Tabs.unstack(forest, layout(forest), top, 1, true, () => bar);

            Tabs.unstack(forest, layout(forest), top, 1, true, () => new FakeTabBar());

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.LEAF);
            assert.equal(leaf.tabbed, false);
            assert.equal(bar.destroyed, true);
        });

        test('a stack of several windows keeps its tabs', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            Tabs.create_stack(forest, layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 3, AUTO, true);

            Tabs.unstack(forest, layout(forest), top, 1, true, () => new FakeTabBar());

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.LEAF);
            assert.equal(leaf.tabbed, true);
            assert.deepEqual(leaf.entities, [1, 3]);
        });

        test('create_stack gives a window that is not stacked tabs, and leaves others alone', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            let made = 0;
            const make = () => {
                made += 1;
                return new FakeTabBar();
            };

            Tabs.create_stack(forest, layout(forest), 2, make);
            Tabs.create_stack(forest, layout(forest), 2, make);
            Tabs.create_stack(forest, layout(forest), 9, make);

            assert.equal(made, 1);
            assert.equal(top.right?.inner.kind === NodeKind.LEAF && top.right.inner.tabbed, true);
        });
    });

    describe('keyboard moves out of stacks', () => {
        const layout = (forest: Forest) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });

        test('a window that leaves a stack of a lone tree takes the empty side, and they line up its way', () => {
            const { forest, top } = forest_with_one();
            Tabs.create_stack(forest, layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, false);

            assert.equal(Tabs.move_in_stack(forest, top, true, 2, Direction.Down, false), true);

            assert.equal(top.right?.lone_window(), 2);
            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(forest.branch_of(2), top);
            assert.deepEqual(top.left.is_leaf() && top.left.inner.entities, [1]);
        });

        test('one that leaves a stack beside another window gets a new branch with the stack', () => {
            const { env } = env_of([1, 2, 3]);
            const forest = new Forest(env);
            const top = forest.create_toplevel(3, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
            forest.attach_window(3, 1, AUTO, false);
            Tabs.create_stack(forest, layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, true);

            assert.equal(Tabs.move_in_stack(forest, top, false, 2, Direction.Up, false), true);

            const split = forest.branch_of(2)!;
            assert.notEqual(split, top);
            assert.equal(forest.parent_of(split), top);
            assert.equal(split.left.lone_window(), 2);
            assert.equal(split.orientation, Orientation.VERTICAL);
            assert.equal(forest.branch_of(1), split);
            assert.equal(forest.branch_of(3), top);
        });

        test('left and right move its tab, and it leaves at the end, or when told to', () => {
            const { forest, top } = forest_with_one();
            Tabs.create_stack(forest, layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, true);
            const leaf = top.left.is_leaf() ? top.left.inner : null;
            assert.deepEqual(leaf?.entities, [1, 2]);

            assert.equal(Tabs.move_in_stack(forest, top, true, 2, Direction.Left, false), false);
            assert.deepEqual(leaf?.entities, [2, 1]);

            assert.equal(Tabs.move_in_stack(forest, top, true, 2, Direction.Right, true), true);
            assert.deepEqual(leaf?.entities, [1]);
            assert.equal(top.right?.lone_window(), 2);
        });
    });
});
