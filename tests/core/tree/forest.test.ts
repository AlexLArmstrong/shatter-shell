import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Branch } from '../../../src/core/tree/branch.js';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { Forest } from '../../../src/core/tree/forest.js';
import { stack_remove } from '../../../src/core/tree/leaf.js';
import { NodeKind } from '../../../src/core/tree/node.js';
import { Orientation } from '../../../src/core/tree/orientation.js';
import { Direction } from '../../../src/core/tree/placement.js';
import * as Rearrange from '../../../src/core/tree/rearrange.js';
import * as Tabs from '../../../src/core/tree/tabs.js';
import * as Trees from '../../../src/core/tree/trees.js';
import { AUTO, at, env_of, FakeTabBar, forest_with_one, leaves_holding } from '../../fakes/fake_tree.js';

describe('Forest', () => {
    test('a new tree has one window, on its monitor and workspace', () => {
        const { forest, top } = forest_with_one();
        assert.equal(top.is_toplevel, true);
        assert.equal(top.left.lone_window(), 1);
        assert.equal(top.right, null);
        assert.equal(top.workspace, 0);
        assert.equal(top.on_primary_display, true);
        assert.equal(forest.find_toplevel([monitorID(0), workspaceID(0)]), top);
        assert.equal(forest.find_toplevel([monitorID(0), workspaceID(1)]), null);
        assert.deepEqual([...forest.toplevels()], [top]);
    });

    test('a window attached to a lone window takes the other side of its branch', () => {
        const { forest, top, attached } = forest_with_one();
        assert.equal(forest.attach_window(1, 2, AUTO, false), top);
        assert.equal(top.right?.lone_window(), 2);
        assert.equal(forest.branch_of(2), top);
        assert.deepEqual(attached, [2]);
        assert.deepEqual(
            [...forest.tiled()].map(([w]) => w),
            [1, 2],
        );
    });

    test('a window attached to one of two windows gets a new branch with it', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const branch = forest.attach_window(1, 3, AUTO, false);

        assert.equal(branch, top);
        assert.equal(top.left.inner.kind, NodeKind.BRANCH);
        const inner = top.left.inner.kind === NodeKind.BRANCH ? top.left.inner.branch : null;
        assert.equal(inner?.left.lone_window(), 1);
        assert.equal(inner?.right?.lone_window(), 3);
        assert.ok(inner);
        assert.equal(forest.parent_of(inner), top);
        assert.equal(forest.branch_of(3), inner);
    });

    test('a window dropped at the left side of another goes left of it, side by side', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        forest.attach_window(2, 3, { orientation: Orientation.VERTICAL, swap: true }, false);

        const inner = top.right?.inner.kind === NodeKind.BRANCH ? top.right.inner.branch : null;
        assert.equal(inner?.orientation, Orientation.VERTICAL);
        assert.equal(inner?.left.lone_window(), 3);
        assert.equal(inner?.right?.lone_window(), 2);
    });

    test('nothing is attached to a window that is not in a tree', () => {
        const { forest } = forest_with_one();
        assert.equal(forest.attach_window(9, 2, AUTO, false), null);
    });

    test('detaching a window of two leaves the other, and says so when untiling', () => {
        const { forest, top, detached } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);

        assert.equal(forest.detach(top, 2, true), top);
        assert.equal(top.right, null);
        assert.equal(forest.branch_of(2), null);
        assert.deepEqual(detached, [2]);

        forest.attach_window(1, 3, AUTO, false);
        forest.detach(top, 3, false);
        assert.deepEqual(detached, [2]);
    });

    test('detaching from a nested branch puts the other window in its place, and removes the branch', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        forest.attach_window(1, 3, AUTO, false);
        const inner = forest.branch_of(3)!;

        assert.equal(forest.detach(inner, 3, true), top);
        assert.equal(top.left.lone_window(), 1);
        assert.equal(inner.detached, true);
        assert.equal(forest.branches.has(inner), false);
    });

    describe('the windows that stay keep their arrangement', () => {
        const VERTICAL_PLACE = { orientation: Orientation.VERTICAL, swap: false };

        /** On a wide screen, window 1 on the left, and 2 above 3 on the right, 2 taking 30% of the height */
        function one_beside_two() {
            const { env } = env_of([1, 2, 3, 4]);
            const forest = new Forest(env);
            const top = forest.create_toplevel(1, at(0, 0, 1600, 1200), [monitorID(0), workspaceID(0)]);
            forest.attach_window(1, 2, AUTO, false);
            forest.attach_window(2, 3, VERTICAL_PLACE, false);
            const right = forest.branch_of(3)!;
            right.set_ratio(right.length() * 0.3);
            assert.equal(right.length_left, 360);
            return { forest, top, right };
        }

        test('the lone window of one side leaving gives the tree the other side, lined up and split as it was', () => {
            const { forest, top, right } = one_beside_two();
            assert.equal(right.orientation, Orientation.VERTICAL);

            assert.equal(forest.detach(top, 1, true), top);

            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(top.left.lone_window(), 2);
            assert.equal(top.right?.lone_window(), 3);
            assert.equal(top.length_left, 360);
            assert.equal(right.detached, true);
        });

        test('likewise when the lone window is on the right', () => {
            const { forest, top } = one_beside_two();
            top.swap_sides();

            forest.detach(top, 1, true);

            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(top.left.lone_window(), 2);
            assert.equal(top.right?.lone_window(), 3);
        });

        test('a window leaving a nested branch leaves its parent lined up as it was', () => {
            // The tree is turned to stack 1 above 2 and 3, though the screen is wide
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.attach_window(2, 3, AUTO, false);
            top.set_orientation(Orientation.VERTICAL);

            assert.equal(forest.detach(forest.branch_of(2)!, 2, true), top);

            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(top.right?.lone_window(), 3);
        });

        test('a window put back where it left, as after minimizing it, gives back the layout from before', () => {
            for (const on_left of [true, false]) {
                const { forest, top } = one_beside_two();
                if (!on_left) top.swap_sides();

                forest.detach(top, 1, true);
                forest.attach_branch(top, 1, on_left);

                assert.equal(top.orientation, Orientation.HORIZONTAL);
                assert.equal(top.length_left, top.length() / 2);
                const side = on_left ? top.left : top.right;
                assert.equal(side?.lone_window(), 1, `on the left: ${on_left}`);
                const sides = forest.branch_of(2)!;
                assert.notEqual(sides, top);
                assert.equal(forest.parent_of(sides), top);
                assert.equal(sides.orientation, Orientation.VERTICAL);
                assert.equal(sides.left.lone_window(), 2);
                assert.equal(sides.right?.lone_window(), 3);
                assert.equal(sides.length_left, Math.round(0.3 * sides.length()));
            }
        });

        test('a tree left with one window still turns to fit its screen, for the window that joins it next', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            top.set_orientation(Orientation.VERTICAL);

            forest.detach(top, 2, true);
            assert.equal(top.orientation, Orientation.HORIZONTAL);
        });
    });

    test('the last window leaving a tree removes it', () => {
        const { forest, top } = forest_with_one();
        assert.equal(forest.detach(top, 1, true), null);
        assert.equal(top.detached, true);
        assert.deepEqual([...forest.toplevels()], []);
    });

    describe('stacks', () => {
        /** A tree whose left leaf is a tabbed stack of window 1, drawn by a fake tab bar */
        function stacked(focused: number | null = null) {
            const made = forest_with_one([1, 2, 3, 4], focused);
            const leaf = made.top.left.inner;
            assert.ok(leaf.kind === NodeKind.LEAF);
            const bar = new FakeTabBar();
            leaf.tabbed = true;
            leaf.bar = bar;
            return { ...made, leaf, bar };
        }

        test('a window attached to a window in a stack joins the stack', () => {
            const { forest, top, leaf, bar } = stacked();
            assert.equal(forest.attach_window(1, 2, AUTO, true), top);
            assert.deepEqual(leaf.entities, [1, 2]);
            assert.equal(bar.updates, 1);
        });

        test('its tab is shown if it has the focus', () => {
            const { forest, bar } = stacked(2);
            forest.attach_window(1, 2, AUTO, true);
            assert.deepEqual(bar.activated, [2]);
        });

        test('a window that is not managed does not join it', () => {
            const { forest, leaf, warnings } = stacked();
            assert.equal(forest.attach_window(1, 9, AUTO, true), null);
            assert.deepEqual(leaf.entities, [1]);
            assert.equal(warnings.length, 1);
        });

        test('a window leaves a stack of several, which keeps its place', () => {
            const { forest, top, leaf } = stacked();
            forest.attach_window(1, 2, AUTO, true);
            assert.equal(forest.detach(top, 2, true), top);
            assert.deepEqual(leaf.entities, [1]);
            assert.equal(top.left.inner, leaf);
        });

        test('the last window leaving a stack takes its tab bar with it', () => {
            const { forest, top, bar } = stacked();
            forest.attach_branch(top, 2, false);
            forest.detach(top, 1, true);
            assert.equal(top.left.lone_window(), 2);
            assert.equal(bar.destroyed, true);
        });
    });

    test('iter walks every side of the tree below a branch', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        forest.attach_window(1, 3, AUTO, false);
        const windows = [...forest.iter(top)].filter(n => n.is_leaf()).map(n => n.inner.entities[0]);
        assert.deepEqual(
            windows.sort((a, b) => (a ?? 0) - (b ?? 0)),
            [1, 2, 3],
        );
    });

    test('its layout keeps where windows go, and which tab bars need placing', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        top.measure(layout, top.area);

        assert.deepEqual(forest.requested.get(1)?.rect, at(0, 0, 500, 500));
        assert.equal(forest.requested.get(2)?.parent, top);
        assert.deepEqual(forest.stack_updates, []);
    });

    describe('looking up the branch of a window or a branch', () => {
        /** Finds the branch that holds a window's leaf by walking every branch, as the forest once did */
        const scan_branch_of = (forest: Forest, window: number) =>
            [...forest.branches].find(f => f.left.has(window) || f.right?.has(window)) ?? null;

        const scan_parent_of = (forest: Forest, child: Branch) =>
            [...forest.branches].find(f => f.left.is_branch(child) || f.right?.is_branch(child)) ?? null;

        /** A generator of numbers in [0, 1) that gives the same ones for the same seed */
        function random(seed: number) {
            return () => {
                seed = (seed + 0x6d2b79f5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
        }

        const N = 24;
        const all = Array.from({ length: N }, (_, i) => i + 1);

        test('agrees with walking the tree, through random attaches, detaches, tabs and swaps', () => {
            for (let seed = 1; seed <= 40; seed++) {
                const next = random(seed);
                const pick = <T>(items: Array<T>): T | undefined => items[Math.floor(next() * items.length)];
                const { env } = env_of(all);
                const forest = new Forest(env);
                const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });
                const make = () => new FakeTabBar();

                for (let step = 0; step < 300; step++) {
                    const tiled = all.filter(w => scan_branch_of(forest, w) !== null);
                    const untiled = all.filter(w => !tiled.includes(w));
                    const w = pick(tiled);
                    const branch = w === undefined ? null : scan_branch_of(forest, w);

                    switch (Math.floor(next() * 10)) {
                        case 0:
                        case 1: {
                            const add = pick(untiled);
                            if (add === undefined) break;
                            if (w === undefined || next() < 0.1) {
                                const ws = workspaceID(Math.floor(next() * 2));
                                if (!forest.find_toplevel([monitorID(0), ws])) {
                                    forest.create_toplevel(add, at(0, 0, 1000, 500), [monitorID(0), ws]);
                                }
                            } else {
                                const place = pick([AUTO, { orientation: Orientation.VERTICAL, swap: next() < 0.5 }])!;
                                forest.attach_window(w, add, place, next() < 0.5);
                            }
                            break;
                        }
                        case 2:
                            if (branch && w !== undefined) forest.detach(branch, w, true);
                            break;
                        case 3:
                            if (w !== undefined) {
                                const changed = Tabs.create_stack(forest, w, make);
                                changed?.measure(layout, changed.area);
                            }
                            break;
                        case 4:
                            if (branch && w !== undefined) {
                                const changed = Tabs.unstack(forest, branch, w, next() < 0.5, make);
                                changed?.measure(layout, changed.area);
                            }
                            break;
                        case 5:
                            if (branch && next() < 0.5) {
                                branch.swap_sides();
                            } else if (branch) {
                                branch.toggle_orientation();
                            }
                            break;
                        case 6: {
                            // Swaps two windows, as dragging one onto another does
                            const other = pick(tiled);
                            const other_branch = other === undefined ? null : scan_branch_of(forest, other);
                            if (!branch || !other_branch || w === undefined || other === undefined || w === other)
                                break;
                            const a = branch.replace_window(w, other);
                            const b = other_branch.replace_window(other, w);
                            if (a && b) {
                                a();
                                b();
                            }
                            break;
                        }
                        case 7: {
                            // Takes a window out of its stack before detaching it, as the keyboard does
                            const side = branch && w !== undefined ? branch.find_side(w) : null;
                            if (!side?.is_leaf() || !side.inner.tabbed || w === undefined) break;
                            stack_remove(side.inner, w);
                            forest.detach(branch!, w, true);
                            break;
                        }
                        case 8: {
                            // Moves a window in or out of its stack, as the keyboard does
                            const found = w === undefined ? null : forest.stack_of(w);
                            if (!found || w === undefined) break;
                            const [stack_branch, , is_left] = found;
                            const direction = pick([Direction.Left, Direction.Right, Direction.Up, Direction.Down])!;
                            Tabs.move_in_stack(forest, stack_branch, is_left, w, direction, next() < 0.3);
                            break;
                        }
                        case 9: {
                            // Drops a window beside a stack, as the mouse does
                            const target = pick(tiled.filter(other => forest.stack_of(other) !== null));
                            if (w === undefined || target === undefined) break;
                            const direction = pick([Direction.Left, Direction.Right, Direction.Up, Direction.Down])!;
                            Tabs.move_beside_stack(forest, w, target, direction);
                            break;
                        }
                    }

                    for (const window of all) {
                        assert.ok(
                            leaves_holding(forest, window) <= 1,
                            `seed ${seed}, step ${step}: window ${window} is in more than one leaf`,
                        );
                    }

                    for (const window of all) {
                        assert.equal(
                            forest.branch_of(window),
                            scan_branch_of(forest, window),
                            `seed ${seed}, step ${step}`,
                        );
                    }
                    for (const f of forest.branches) {
                        assert.equal(forest.parent_of(f), scan_parent_of(forest, f), `seed ${seed}, step ${step}`);
                    }
                    assert.deepEqual(
                        [...forest.toplevels()],
                        [...forest.branches].filter(f => f.is_toplevel),
                        `seed ${seed}, step ${step}`,
                    );
                    assert.equal(
                        forest.leaves.size,
                        all.filter(w => scan_branch_of(forest, w) !== null).length,
                        `seed ${seed}, step ${step}: the forest remembers windows that left it`,
                    );
                }
            }
        });

        test('a branch that leaves the tree no longer holds its windows', () => {
            const { forest, top } = forest_with_one();
            forest.detach(top, 1, true);
            assert.equal(forest.branch_of(1), null);
            assert.equal(forest.leaves.size, 0);
            assert.equal(top.left.is_leaf() && top.left.inner.parent, null);
        });
    });

    describe('auto-tiling decisions', () => {
        const layout = (forest: Forest) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });
        const make = () => new FakeTabBar();

        test('the sibling of a window is the other leaf of its branch, when both have one window', () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.sibling_of(1), 2);
            assert.equal(forest.sibling_of(2), 1);
            assert.notEqual(forest.siblings(1, 2), null);

            forest.attach_window(2, 3, AUTO, false);
            assert.equal(forest.sibling_of(1), null);
            assert.equal(forest.siblings(1, 3), null);
        });

        test('the stack of a window is its tabbed leaf, and which side of its branch that is', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.stack_of(2), null);

            Tabs.create_stack(forest, 2, make);
            const [branch, leaf, left] = forest.stack_of(2)!;
            assert.equal(branch, top);
            assert.equal(leaf, top.right);
            assert.equal(left, false);
        });

        test("a window's stack is known only from the tree: its tab bar while it has one, and none after", () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.stack_of(1), null);
            assert.equal(forest.bar_of(1), null);

            const bar = new FakeTabBar();
            Tabs.create_stack(forest, 1, () => bar);
            assert.notEqual(forest.stack_of(1), null);
            assert.equal(forest.bar_of(1), bar);
            assert.equal(forest.bar_of(2), null);

            forest.detach(forest.branch_of(1)!, 1, true);
            assert.equal(forest.stack_of(1), null);
            assert.equal(forest.bar_of(1), null);
        });

        test('swapping two windows swaps them in the tree, and a stacked one stands for its active tab', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.attach_window(2, 3, AUTO, false);
            Tabs.create_stack(forest, 3, make);
            forest.attach_window(3, 4, AUTO, false);

            const swapped = Rearrange.swap_windows(forest, 1, 4);

            assert.deepEqual(swapped?.windows, [1, 3]);
            assert.equal(top.left.lone_window(), 3);
            assert.equal(forest.branch_of(1), forest.branch_of(4));
        });

        test('toggling the orientation turns the branch of a window, but not of a maximized or untiled one', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const before = top.orientation;

            assert.equal(Rearrange.toggle_orientation(forest, layout(forest), 1, true).ok, false);
            assert.equal(Rearrange.toggle_orientation(forest, layout(forest), 9, false).ok, false);
            assert.equal(top.orientation, before);

            assert.equal(Rearrange.toggle_orientation(forest, layout(forest), 1, false).ok, true);
            assert.notEqual(top.orientation, before);
        });

        test('releasing everything untiles every window and gives the tab bars back', () => {
            const { forest, detached } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            Tabs.create_stack(forest, 2, make);

            const bars = Trees.release_all(forest);

            assert.deepEqual(
                detached.sort((a, b) => a - b),
                [1, 2],
            );
            assert.equal(bars.length, 1);
            assert.equal([...forest.bars()].length, 0);
        });
    });
});
