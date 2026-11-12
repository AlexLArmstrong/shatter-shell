import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { Forest } from '../../../src/core/tree/forest.js';
import { NodeKind } from '../../../src/core/tree/node.js';
import { Orientation } from '../../../src/core/tree/orientation.js';
import { Direction } from '../../../src/core/tree/placement.js';
import * as Tabs from '../../../src/core/tree/tabs.js';
import { AUTO, at, env_of, FakeTabBar, forest_with_one, leaves_holding } from '../../fakes/fake_tree.js';

describe('Tabs', () => {
    describe('tabs', () => {
        const layout = (forest: Forest) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });

        test('toggling a lone window gives its leaf tabs and a tab bar', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const bars: Array<FakeTabBar> = [];

            const changed = Tabs.unstack(forest, top, 1, true, () => {
                const bar = new FakeTabBar();
                bars.push(bar);
                return bar;
            });
            assert.equal(changed, top);
            top.measure(layout(forest), top.area);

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
            Tabs.unstack(forest, top, 1, true, () => bar);

            Tabs.unstack(forest, top, 1, true, () => new FakeTabBar());

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.LEAF);
            assert.equal(leaf.tabbed, false);
            assert.equal(bar.destroyed, true);
        });

        test('a stack of several windows keeps its tabs', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            Tabs.create_stack(forest, 1, () => new FakeTabBar());
            forest.attach_window(1, 3, AUTO, true);

            Tabs.unstack(forest, top, 1, true, () => new FakeTabBar());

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

            Tabs.create_stack(forest, 2, make);
            Tabs.create_stack(forest, 2, make);
            Tabs.create_stack(forest, 9, make);

            assert.equal(made, 1);
            assert.equal(top.right?.inner.kind === NodeKind.LEAF && top.right.inner.tabbed, true);
        });
    });

    describe('dropping a window beside a stack', () => {
        /** A tree of windows 1 and 2 on the left, and a stack of window 3 on the right */
        function beside_a_stack() {
            const fixture = forest_with_one();
            const { forest } = fixture;
            forest.attach_window(1, 3, AUTO, false);
            Tabs.create_stack(forest, 3, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, false);
            return fixture;
        }

        test('a window from elsewhere in the tree leaves its place, and is in one leaf, beside the stack', () => {
            const { forest, top } = beside_a_stack();

            const { left, beside } = Tabs.move_beside_stack(forest, 1, 3, Direction.Left);

            for (const window of [1, 2, 3]) assert.equal(leaves_holding(forest, window), 1, `window ${window}`);
            assert.equal(beside, top);
            assert.equal(left, top);
            // Window 2 is left alone on the left, and window 1 shares a new branch with the stack
            assert.equal(top.left.lone_window(), 2);
            const split = forest.branch_of(1);
            assert.ok(split && split !== top);
            assert.equal(split.left.lone_window(), 1);
            assert.deepEqual(split.right?.is_leaf() && split.right.inner.entities, [3]);
            assert.equal(split.orientation, Orientation.HORIZONTAL);
            assert.equal(forest.branch_of(3), split);
        });

        test('the lone window of one side of a tree, dropped beside the stack on the other, leaves that side as it was', () => {
            // Window 1 on the left, and on the right a stack of 2 and 3 above window 4
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.attach_window(2, 4, { orientation: Orientation.VERTICAL, swap: false }, false);
            Tabs.create_stack(forest, 2, () => new FakeTabBar());
            forest.attach_window(2, 3, AUTO, true);

            Tabs.move_beside_stack(forest, 1, 2, Direction.Right);
            top.measure(
                forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false }),
                top.area,
            );

            // The stack and window 1 share the top, and window 4 has the bottom to itself
            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(top.right?.lone_window(), 4);
            const split = forest.branch_of(1)!;
            assert.equal(split.orientation, Orientation.HORIZONTAL);
            assert.deepEqual(split.left.is_leaf() && split.left.inner.entities, [2, 3]);
            assert.equal(split.right?.lone_window(), 1);
            assert.deepEqual(forest.requested.get(4)?.rect, at(0, 250, 1000, 250));
        });

        test('a window of another stack leaves that one, and is in one leaf', () => {
            const { forest } = beside_a_stack();
            Tabs.create_stack(forest, 2, () => new FakeTabBar());
            forest.attach_window(2, 4, AUTO, true);

            Tabs.move_beside_stack(forest, 4, 3, Direction.Down);

            for (const window of [1, 2, 3, 4]) assert.equal(leaves_holding(forest, window), 1, `window ${window}`);
            assert.equal(forest.stack_of(2)?.[1].inner.entities.includes(4), false);
        });

        test('a window that is tiled already is refused, so that it is never in two leaves', () => {
            const { forest, top, warnings } = beside_a_stack();

            assert.equal(Tabs.put_beside_stack(forest, top, false, 1, Direction.Left), false);

            assert.equal(leaves_holding(forest, 1), 1);
            assert.equal(warnings.length, 1);
        });
    });

    describe('keyboard moves out of stacks', () => {
        test('a window that leaves a stack of a lone tree takes the empty side, and they line up its way', () => {
            const { forest, top } = forest_with_one();
            Tabs.create_stack(forest, 1, () => new FakeTabBar());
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
            Tabs.create_stack(forest, 1, () => new FakeTabBar());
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
            Tabs.create_stack(forest, 1, () => new FakeTabBar());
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
