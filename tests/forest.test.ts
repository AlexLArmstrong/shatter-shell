import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Fork } from '../src/core/fork.js';
import type { Rect } from '../src/core/geom.js';
import type { NodeStack } from '../src/core/node.js';

import { Forest, type TabBar, type TreeEnv } from '../src/core/forest.js';
import { monitorID, workspaceID } from '../src/core/ids.js';
import { LayoutSizes } from '../src/core/layout_sizes.js';
import { Movement } from '../src/core/movement.js';
import { NodeKind, stack_remove } from '../src/core/node.js';
import { Orientation } from '../src/core/orientation.js';
import { Direction } from '../src/core/placement.js';
import { resize } from '../src/core/resize.js';

/** A tab bar that remembers what it was asked */
class FakeTabBar implements TabBar {
    activated: Array<number> = [];
    destroyed = false;
    activate(window: number) {
        this.activated.push(window);
    }
    destroy() {
        this.destroyed = true;
    }
}

const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/** The environment of a forest, with workspaces A and B, of which A is active */
function env_of(windows: Array<number>, focused: number | null = null) {
    const workspaces: Array<object> = [{ name: 'A' }, { name: 'B' }];
    /** The work area of every monitor, and whether smart gaps are on, which a test can change */
    const screen = { work_area: at(0, 0, 1600, 900), smart_gaps: false, workspaces_only_on_primary: false };
    const updated: Array<NodeStack> = [];
    const warnings: Array<string> = [];
    const env: TreeEnv = {
        workspaces: {
            index_of: w => workspaces.indexOf(w),
            at: i => workspaces[i] ?? null,
            count: () => workspaces.length,
            append: () => workspaces.push({ name: `${workspaces.length}` }),
        },
        tabs: { update: leaf => updated.push(leaf) },
        sizes: new LayoutSizes(1),
        has_window: window => windows.includes(window),
        has_focus: window => window === focused,
        primary_monitor: () => monitorID(0),
        work_area: () => screen.work_area,
        smart_gaps: () => screen.smart_gaps,
        workspaces_only_on_primary: () => screen.workspaces_only_on_primary,
        active_workspace: () => workspaces[0]!,
        warn: message => warnings.push(message),
    };
    return { env, updated, warnings, workspaces, screen };
}

const AUTO = { auto: 0 } as const;

/** A forest with one tree of window 1, on monitor 0 and workspace 0, and what it attached and detached */
function forest_with_one(windows: Array<number> = [1, 2, 3, 4], focused: number | null = null) {
    const { env, updated, warnings } = env_of(windows, focused);
    const forest = new Forest<FakeTabBar>(env);
    const attached: Array<number> = [];
    const detached: Array<number> = [];
    forest.connect_on_attach(w => attached.push(w)).connect_on_detach(w => detached.push(w));
    const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
    return { forest, top, attached, detached, updated, warnings };
}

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

    test('a window attached to a lone window takes the other branch of its fork', () => {
        const { forest, top, attached } = forest_with_one();
        assert.equal(forest.attach_window(1, 2, AUTO, false), top);
        assert.equal(top.right?.lone_window(), 2);
        assert.equal(forest.fork_of(2), top);
        assert.deepEqual(attached, [2]);
        assert.deepEqual(
            [...forest.tiled()].map(([w]) => w),
            [1, 2],
        );
    });

    test('a window attached to one of two windows gets a new fork with it', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const fork = forest.attach_window(1, 3, AUTO, false);

        assert.equal(fork, top);
        assert.equal(top.left.inner.kind, NodeKind.FORK);
        const inner = top.left.inner.kind === NodeKind.FORK ? top.left.inner.fork : null;
        assert.equal(inner?.left.lone_window(), 1);
        assert.equal(inner?.right?.lone_window(), 3);
        assert.ok(inner);
        assert.equal(forest.parent_of(inner), top);
        assert.equal(forest.fork_of(3), inner);
    });

    test('a window dropped at the left side of another goes left of it, side by side', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        forest.attach_window(2, 3, { orientation: Orientation.VERTICAL, swap: true }, false);

        const inner = top.right?.inner.kind === NodeKind.FORK ? top.right.inner.fork : null;
        assert.equal(inner?.orientation, Orientation.VERTICAL);
        assert.equal(inner?.left.lone_window(), 3);
        assert.equal(inner?.right?.lone_window(), 2);
    });

    test('nothing is attached to a window that is not in a tree', () => {
        const { forest } = forest_with_one();
        assert.equal(forest.attach_window(9, 2, AUTO, false), null);
    });

    test('detaching a window of two leaves the other, and says so', () => {
        const { forest, top, detached } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);

        assert.equal(forest.detach(top, 2), top);
        assert.equal(top.right, null);
        assert.equal(forest.fork_of(2), null);
        assert.deepEqual(detached, [2]);
    });

    test('detaching from a nested fork puts the other window in its place, and removes the fork', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        forest.attach_window(1, 3, AUTO, false);
        const inner = forest.fork_of(3)!;

        assert.equal(forest.detach(inner, 3), top);
        assert.equal(top.left.lone_window(), 1);
        assert.equal(inner.detached, true);
        assert.equal(forest.forks.has(inner), false);
    });

    test('the last window leaving a tree removes it', () => {
        const { forest, top } = forest_with_one();
        assert.equal(forest.detach(top, 1), null);
        assert.equal(top.detached, true);
        assert.deepEqual([...forest.toplevels()], []);
    });

    describe('stacks', () => {
        /** A tree whose left leaf is a tabbed stack of window 1, drawn by a fake tab bar */
        function stacked(focused: number | null = null) {
            const made = forest_with_one([1, 2, 3, 4], focused);
            const leaf = made.top.left.inner;
            assert.ok(leaf.kind === NodeKind.STACK);
            const bar = new FakeTabBar();
            leaf.tabbed = true;
            leaf.idx = made.forest.stacks.insert(bar);
            return { ...made, leaf, bar };
        }

        test('a window attached to a window in a stack joins the stack', () => {
            const { forest, top, leaf, updated } = stacked();
            assert.equal(forest.attach_window(1, 2, AUTO, true), top);
            assert.deepEqual(leaf.entities, [1, 2]);
            assert.equal(updated.length, 1);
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
            assert.equal(forest.detach(top, 2), top);
            assert.deepEqual(leaf.entities, [1]);
            assert.equal(top.left.inner, leaf);
        });

        test('the last window leaving a stack takes its tab bar with it', () => {
            const { forest, top, bar } = stacked();
            forest.attach_fork(top, 2, false);
            forest.detach(top, 1);
            assert.equal(top.left.lone_window(), 2);
            assert.equal(bar.destroyed, true);
        });
    });

    describe('tabs', () => {
        const layout = (forest: Forest<FakeTabBar>) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });

        test('toggling a lone window gives its leaf tabs and a tab bar', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const bars: Array<FakeTabBar> = [];

            forest.tabs.unstack(layout(forest), top, 1, true, () => {
                const bar = new FakeTabBar();
                bars.push(bar);
                return bar;
            });

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.STACK);
            assert.equal(leaf.tabbed, true);
            assert.equal(forest.view_of(leaf), bars[0]);
            assert.equal(forest.requested.get(1)?.rect.y, 20);
        });

        test('toggling a stack of only that window takes its tabs and tab bar', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const bar = new FakeTabBar();
            forest.tabs.unstack(layout(forest), top, 1, true, () => bar);

            forest.tabs.unstack(layout(forest), top, 1, true, () => new FakeTabBar());

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.STACK);
            assert.equal(leaf.tabbed, false);
            assert.equal(bar.destroyed, true);
        });

        test('a stack of several windows keeps its tabs', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.tabs.create_stack(layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 3, AUTO, true);

            forest.tabs.unstack(layout(forest), top, 1, true, () => new FakeTabBar());

            const leaf = top.left.inner;
            assert.ok(leaf.kind === NodeKind.STACK);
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

            forest.tabs.create_stack(layout(forest), 2, make);
            forest.tabs.create_stack(layout(forest), 2, make);
            forest.tabs.create_stack(layout(forest), 9, make);

            assert.equal(made, 1);
            assert.equal(top.right?.inner.kind === NodeKind.STACK && top.right.inner.tabbed, true);
        });
    });

    test('iter walks every branch of the tree below a fork', () => {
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

    test('resizing a window grows its side of the fork', () => {
        const { forest, top } = forest_with_one();
        forest.attach_window(1, 2, AUTO, false);
        const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        resize(forest, layout, top, 1, Movement.GROW | Movement.RIGHT, at(0, 0, 600, 500));

        assert.equal(top.length_left, 600);
        assert.equal(forest.requested.get(1)?.rect.width, 608);
    });

    describe('looking up the fork of a window or a fork', () => {
        /** Finds the fork that holds a window's leaf by walking every fork, as the forest once did */
        const scan_fork_of = (forest: Forest<FakeTabBar>, window: number) =>
            [...forest.forks].find(f => f.left.has(window) || f.right?.has(window)) ?? null;

        const scan_parent_of = (forest: Forest<FakeTabBar>, child: Fork) =>
            [...forest.forks].find(f => f.left.is_fork(child) || f.right?.is_fork(child)) ?? null;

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
                const forest = new Forest<FakeTabBar>(env);
                const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });
                const make = () => new FakeTabBar();

                for (let step = 0; step < 300; step++) {
                    const tiled = all.filter(w => scan_fork_of(forest, w) !== null);
                    const untiled = all.filter(w => !tiled.includes(w));
                    const w = pick(tiled);
                    const fork = w === undefined ? null : scan_fork_of(forest, w);

                    switch (Math.floor(next() * 9)) {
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
                            if (fork && w !== undefined) forest.detach(fork, w);
                            break;
                        case 3:
                            if (w !== undefined) forest.tabs.create_stack(layout, w, make);
                            break;
                        case 4:
                            if (fork && w !== undefined) forest.tabs.unstack(layout, fork, w, next() < 0.5, make);
                            break;
                        case 5:
                            if (fork && next() < 0.5) {
                                fork.swap_branches();
                            } else if (fork) {
                                fork.toggle_orientation();
                            }
                            break;
                        case 6: {
                            // Swaps two windows, as dragging one onto another does
                            const other = pick(tiled);
                            const other_fork = other === undefined ? null : scan_fork_of(forest, other);
                            if (!fork || !other_fork || w === undefined || other === undefined || w === other) break;
                            const a = fork.replace_window(env.tabs, w, other);
                            const b = other_fork.replace_window(env.tabs, other, w);
                            if (a && b) {
                                a();
                                b();
                            }
                            break;
                        }
                        case 7: {
                            // Takes a window out of its stack before detaching it, as the keyboard does
                            const branch = fork && w !== undefined ? fork.find_branch(w) : null;
                            if (!branch?.is_leaf() || !branch.inner.tabbed || w === undefined) break;
                            stack_remove(env.tabs, branch.inner, w);
                            forest.detach(fork!, w);
                            break;
                        }
                        case 8: {
                            // Moves a window in or out of its stack, as the keyboard does
                            const found = w === undefined ? null : forest.stack_of(w);
                            if (!found || w === undefined) break;
                            const [stack_fork, , is_left] = found;
                            const direction = pick([Direction.Left, Direction.Right, Direction.Up, Direction.Down])!;
                            forest.tabs.move_in_stack(stack_fork, is_left, w, direction, next() < 0.3);
                            break;
                        }
                    }

                    for (const window of all) {
                        assert.equal(
                            forest.fork_of(window),
                            scan_fork_of(forest, window),
                            `seed ${seed}, step ${step}`,
                        );
                    }
                    for (const f of forest.forks) {
                        assert.equal(forest.parent_of(f), scan_parent_of(forest, f), `seed ${seed}, step ${step}`);
                    }
                    assert.deepEqual(
                        [...forest.toplevels()],
                        [...forest.forks].filter(f => f.is_toplevel),
                        `seed ${seed}, step ${step}`,
                    );
                    assert.equal(
                        forest.leaves.size,
                        all.filter(w => scan_fork_of(forest, w) !== null).length,
                        `seed ${seed}, step ${step}: the forest remembers windows that left it`,
                    );
                }
            }
        });

        test('a fork that leaves the tree no longer holds its windows', () => {
            const { forest, top } = forest_with_one();
            forest.detach(top, 1);
            assert.equal(forest.fork_of(1), null);
            assert.equal(forest.leaves.size, 0);
            assert.equal(top.left.is_leaf() && top.left.inner.parent, null);
        });
    });

    describe('moving and fitting trees', () => {
        const layout = (forest: Forest<FakeTabBar>) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        /** A forest with workspaces A, B and C, and a tree of one window on each workspace in `trees` */
        function forest_of(trees: Array<[monitor: number, workspace: number]>) {
            const { env, workspaces, screen } = env_of([1, 2, 3, 4]);
            workspaces.push({ name: 'C' });
            const forest = new Forest<FakeTabBar>(env);
            const forks = trees.map(([m, w], i) =>
                forest.create_toplevel(i + 1, at(0, 0, 1000, 500), [monitorID(m), workspaceID(w)]),
            );
            return { forest, forks, workspaces, screen };
        }

        test('a tree moving to a monitor takes its lowest workspace without a tree that stays', () => {
            const { forest, forks } = forest_of([
                [0, 0],
                [0, 2],
            ]);
            assert.equal(forest.trees.unused_workspace(monitorID(0), new Set()), 1);
            // A tree that is moving leaves its workspace
            assert.equal(forest.trees.unused_workspace(monitorID(0), new Set([forks[0]!])), 0);
            // Trees on other monitors don't count
            assert.equal(forest.trees.unused_workspace(monitorID(1), new Set()), 0);
        });

        test('when the free workspace is the last one, or there is none, a new one is added after the last', () => {
            const { forest, workspaces } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            assert.equal(forest.trees.unused_workspace(monitorID(0), new Set()), 3);
            assert.equal(workspaces.length, 4);
        });

        test('a moved tree is on its new monitor and workspace, in the outer area, split in half', () => {
            const { forest, forks } = forest_of([[0, 0]]);
            const top = forks[0]!;
            forest.attach_window(1, 2, AUTO, false);
            top.set_ratio(700);

            forest.trees.move_tree(layout(forest), top, monitorID(1), workspaceID(2), at(2000, 0, 1600, 900));

            assert.equal(top.monitor, 1);
            assert.equal(top.workspace, 2);
            assert.equal(top.on_primary_display, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(at(2000, 0, 1600, 900)));
            assert.equal(top.length_left, top.length() / 2);
            assert.equal(forest.requested.get(2)?.parent, top);
        });

        test('with smart gaps, a tree of one window fills the work area, and with two, the outer area', () => {
            const { forest, forks, screen } = forest_of([[0, 0]]);
            const top = forks[0]!;
            screen.smart_gaps = true;

            forest.trees.fit(layout(forest), top);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);

            forest.attach_window(1, 2, AUTO, false);
            forest.trees.fit(layout(forest), top);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(screen.work_area));
        });

        test('with smart gaps, a new tree has no outer gaps until a second window joins, and again when it leaves', () => {
            const { forest, screen } = forest_of([]);
            screen.smart_gaps = true;
            const outer = new LayoutSizes(1).outer_area(screen.work_area);

            const top = forest.trees.add_tree(1, [monitorID(0), workspaceID(0)]);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);

            forest.attach_window(1, 2, AUTO, false);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, outer);

            forest.detach(top, 2);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);
        });

        test('without smart gaps, a new tree is in the outer area', () => {
            const { forest, screen } = forest_of([]);
            const top = forest.trees.add_tree(1, [monitorID(0), workspaceID(0)]);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(screen.work_area));
        });

        test('a bigger outer gap moves every tree in from its edges, by the change on each side', () => {
            const { forest, forks } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            forest.trees.move_in(8);
            for (const fork of forks) assert.deepEqual(fork.area, at(8, 8, 984, 484));
        });

        test('a bigger outer gap leaves a smart-gapped tree where it is', () => {
            const { forest, forks } = forest_of([[0, 0]]);
            const top = forks[0]!;
            top.smart_gapped = true;
            const before = { ...top.area };

            forest.trees.move_in(8);
            assert.deepEqual(top.area, before);
        });

        test('the trees that smart gaps change are those of one window', () => {
            const { forest, forks } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            forest.attach_window(1, 3, AUTO, false);
            assert.deepEqual([...forest.trees.lone_trees()], [forks[1]]);
        });

        test('fitting a tree keeps the ratio of its top fork', () => {
            const { forest, forks } = forest_of([[0, 0]]);
            const top = forks[0]!;
            forest.attach_window(1, 2, AUTO, false);
            top.prev_ratio = 0.25;

            forest.trees.fit(layout(forest), top);

            assert.equal(top.length_left, Math.round(0.25 * top.length()));
        });
    });

    describe('auto-tiling decisions', () => {
        const layout = (forest: Forest<FakeTabBar>) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });
        const make = () => new FakeTabBar();

        test('the sibling of a window is the other leaf of its fork, when both have one window', () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.sibling_of(1), 2);
            assert.equal(forest.sibling_of(2), 1);
            assert.notEqual(forest.siblings(1, 2), null);

            forest.attach_window(2, 3, AUTO, false);
            assert.equal(forest.sibling_of(1), null);
            assert.equal(forest.siblings(1, 3), null);
        });

        test('the stack of a window is its tabbed leaf, and which side of its fork that is', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.stack_of(2), null);

            forest.tabs.create_stack(layout(forest), 2, make);
            const [fork, leaf, left] = forest.stack_of(2)!;
            assert.equal(fork, top);
            assert.equal(leaf, top.right);
            assert.equal(left, false);
        });

        test("a window's stack is known only from the tree: its tab bar while it has one, and none after", () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            assert.equal(forest.stack_id(1), null);
            assert.equal(forest.bar_of(1), null);

            const bar = new FakeTabBar();
            forest.tabs.create_stack(layout(forest), 1, () => bar);
            assert.notEqual(forest.stack_id(1), null);
            assert.equal(forest.bar_of(1), bar);
            assert.equal(forest.bar_of(2), null);

            forest.detach(forest.fork_of(1)!, 1);
            assert.equal(forest.stack_id(1), null);
            assert.equal(forest.bar_of(1), null);
        });

        test('a new window goes beside the largest tilable window of the tree there, or into a new tree', () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const sizes = new Map([
                [1, 100],
                [2, 300],
            ]);
            const size_of = (w: number) => sizes.get(w) ?? null;

            assert.deepEqual(forest.trees.tile_target([monitorID(0), workspaceID(0)], size_of), {
                id: [0, 0],
                onto: 2,
            });
            sizes.delete(2);
            assert.equal(forest.trees.tile_target([monitorID(0), workspaceID(0)], size_of).onto, 1);
            assert.equal(forest.trees.tile_target([monitorID(0), workspaceID(1)], size_of).onto, null);
        });

        test('with workspaces only on the primary monitor, another monitor has its tree on its first workspace', () => {
            const { env, screen } = env_of([1, 2]);
            const forest = new Forest<FakeTabBar>(env);
            forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(1), workspaceID(0)]);
            screen.workspaces_only_on_primary = true;

            assert.deepEqual(
                forest.trees.tile_target([monitorID(1), workspaceID(1)], () => 1),
                { id: [1, 0], onto: 1 },
            );
            assert.deepEqual(
                forest.trees.tile_target([monitorID(0), workspaceID(1)], () => 1),
                { id: [0, 1], onto: null },
            );
        });

        test('swapping two windows swaps them in the tree, and a stacked one stands for its active tab', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.attach_window(2, 3, AUTO, false);
            forest.tabs.create_stack(layout(forest), 3, make);
            forest.attach_window(3, 4, AUTO, false);

            const swapped = forest.swap_windows(1, 4);

            assert.deepEqual(swapped?.windows, [1, 3]);
            assert.equal(top.left.lone_window(), 3);
            assert.equal(forest.fork_of(1), forest.fork_of(4));
        });

        test('toggling the orientation turns the fork of a window, but not of a maximized or untiled one', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const before = top.orientation;

            assert.equal(forest.toggle_orientation(layout(forest), 1, true).ok, false);
            assert.equal(forest.toggle_orientation(layout(forest), 9, false).ok, false);
            assert.equal(top.orientation, before);

            assert.equal(forest.toggle_orientation(layout(forest), 1, false).ok, true);
            assert.notEqual(top.orientation, before);
        });

        test('releasing everything untiles every window and gives the tab bars back', () => {
            const { forest, detached } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            forest.tabs.create_stack(layout(forest), 2, make);

            const bars = forest.release_all();

            assert.deepEqual(
                detached.sort((a, b) => a - b),
                [1, 2],
            );
            assert.equal(bars.length, 1);
            assert.equal([...forest.stacks.values()].length, 0);
        });

        describe('settle', () => {
            test('a window that moved on its own is tiled where it is now', () => {
                const { forest, top } = forest_with_one();
                forest.attach_window(1, 2, AUTO, false);
                // Two workspaces on, as one on would fit a workspace inserted before the tree
                const a = { name: 'A' };
                const c = { name: 'C' };
                const retiled: Array<number> = [];

                forest.trees.settle(
                    [
                        {
                            fork: top,
                            index: 0,
                            windows: [
                                { window: 1, workspace: a, index: 0 },
                                { window: 2, workspace: c, index: 2 },
                            ],
                        },
                    ],
                    w => retiled.push(w),
                );

                assert.deepEqual(retiled, [2]);
            });

            test("a tree whose workspace was removed moves whole where its windows went, if there's no tree there", () => {
                const { env, workspaces } = env_of([1, 2]);
                const forest = new Forest<FakeTabBar>(env);
                const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(1)]);
                const a = workspaces[0]!;
                workspaces.splice(1, 1);
                const retiled: Array<number> = [];

                forest.trees.settle([{ fork: top, index: -1, windows: [{ window: 1, workspace: a, index: 0 }] }], w =>
                    retiled.push(w),
                );

                assert.equal(top.workspace, 0);
                assert.deepEqual(retiled, []);
            });

            test('and its windows are tiled there one by one, if a tree is there already', () => {
                const { env, workspaces } = env_of([1, 2]);
                const forest = new Forest<FakeTabBar>(env);
                forest.create_toplevel(2, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
                const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(1)]);
                const a = workspaces[0]!;
                workspaces.splice(1, 1);
                const retiled: Array<number> = [];

                forest.trees.settle(
                    [
                        {
                            fork: top,
                            index: -1,
                            windows: [{ window: 1, workspace: a, index: 0 }],
                        },
                    ],
                    w => retiled.push(w),
                );

                assert.deepEqual(retiled, [1]);
            });
        });
    });

    describe('keyboard moves out of stacks', () => {
        const layout = (forest: Forest<FakeTabBar>) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 20, manually_moved: () => false });

        test('a window that leaves a stack of a lone tree takes the empty side, and they line up its way', () => {
            const { forest, top } = forest_with_one();
            forest.tabs.create_stack(layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, false);

            assert.equal(forest.tabs.move_in_stack(top, true, 2, Direction.Down, false), true);

            assert.equal(top.right?.lone_window(), 2);
            assert.equal(top.orientation, Orientation.VERTICAL);
            assert.equal(forest.fork_of(2), top);
            assert.deepEqual(top.left.is_leaf() && top.left.inner.entities, [1]);
        });

        test('one that leaves a stack beside another window gets a new fork with the stack', () => {
            const { env } = env_of([1, 2, 3]);
            const forest = new Forest<FakeTabBar>(env);
            const top = forest.create_toplevel(3, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
            forest.attach_window(3, 1, AUTO, false);
            forest.tabs.create_stack(layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, true);

            assert.equal(forest.tabs.move_in_stack(top, false, 2, Direction.Up, false), true);

            const split = forest.fork_of(2)!;
            assert.notEqual(split, top);
            assert.equal(forest.parent_of(split), top);
            assert.equal(split.left.lone_window(), 2);
            assert.equal(split.orientation, Orientation.VERTICAL);
            assert.equal(forest.fork_of(1), split);
            assert.equal(forest.fork_of(3), top);
        });

        test('left and right move its tab, and it leaves at the end, or when told to', () => {
            const { forest, top } = forest_with_one();
            forest.tabs.create_stack(layout(forest), 1, () => new FakeTabBar());
            forest.attach_window(1, 2, AUTO, true);
            const leaf = top.left.is_leaf() ? top.left.inner : null;
            assert.deepEqual(leaf?.entities, [1, 2]);

            assert.equal(forest.tabs.move_in_stack(top, true, 2, Direction.Left, false), false);
            assert.deepEqual(leaf?.entities, [2, 1]);

            assert.equal(forest.tabs.move_in_stack(top, true, 2, Direction.Right, true), true);
            assert.deepEqual(leaf?.entities, [1]);
            assert.equal(top.right?.lone_window(), 2);
        });
    });
});
