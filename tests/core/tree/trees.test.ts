import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { LayoutSizes } from '../../../src/core/geometry/layout_sizes.js';
import { Forest } from '../../../src/core/tree/forest.js';
import * as Trees from '../../../src/core/tree/trees.js';
import { AUTO, at, env_of, forest_with_one } from '../../fakes/fake_tree.js';

describe('Trees', () => {
    describe('moving and fitting trees', () => {
        const layout = (forest: Forest) =>
            forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });

        /** A forest with workspaces A, B and C, and a tree of one window on each workspace in `trees` */
        function forest_of(trees: Array<[monitor: number, workspace: number]>) {
            const { env, workspaces, screen } = env_of([1, 2, 3, 4]);
            workspaces.push({ name: 'C' });
            const forest = new Forest(env);
            const branches = trees.map(([m, w], i) =>
                forest.create_toplevel(i + 1, at(0, 0, 1000, 500), [monitorID(m), workspaceID(w)]),
            );
            return { forest, branches, workspaces, screen };
        }

        test('a tree moving to a monitor takes its lowest workspace without a tree that stays', () => {
            const { forest, branches } = forest_of([
                [0, 0],
                [0, 2],
            ]);
            assert.equal(Trees.unused_workspace(forest, monitorID(0), new Set()), 1);
            // A tree that is moving leaves its workspace
            assert.equal(Trees.unused_workspace(forest, monitorID(0), new Set([branches[0]!])), 0);
            // Trees on other monitors don't count
            assert.equal(Trees.unused_workspace(forest, monitorID(1), new Set()), 0);
        });

        test('when the free workspace is the last one, or there is none, a new one is added after the last', () => {
            const { forest, workspaces } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            assert.equal(Trees.unused_workspace(forest, monitorID(0), new Set()), 3);
            assert.equal(workspaces.length, 4);
        });

        test('a moved tree is on its new monitor and workspace, in the outer area, split in half', () => {
            const { forest, branches } = forest_of([[0, 0]]);
            const top = branches[0]!;
            forest.attach_window(1, 2, AUTO, false);
            top.set_ratio(700);

            Trees.move_tree(forest, layout(forest), top, monitorID(1), workspaceID(2), at(2000, 0, 1600, 900));

            assert.equal(top.monitor, 1);
            assert.equal(top.workspace, 2);
            assert.equal(top.on_primary_display, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(at(2000, 0, 1600, 900)));
            assert.equal(top.length_left, top.length() / 2);
            assert.equal(forest.requested.get(2)?.parent, top);
        });

        test('with smart gaps, a tree of one window fills the work area, and with two, the outer area', () => {
            const { forest, branches, screen } = forest_of([[0, 0]]);
            const top = branches[0]!;
            screen.smart_gaps = true;

            Trees.fit(forest, layout(forest), top);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);

            forest.attach_window(1, 2, AUTO, false);
            Trees.fit(forest, layout(forest), top);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(screen.work_area));
        });

        test('with smart gaps, a new tree has no outer gaps until a second window joins, and again when it leaves', () => {
            const { forest, screen } = forest_of([]);
            screen.smart_gaps = true;
            const outer = new LayoutSizes(1).outer_area(screen.work_area);

            const top = Trees.add_tree(forest, 1, [monitorID(0), workspaceID(0)]);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);

            Trees.attach_window(forest, 1, 2, AUTO, false);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, outer);

            Trees.detach(forest, top, 2, true);
            assert.equal(top.smart_gapped, true);
            assert.deepEqual(top.area, screen.work_area);
        });

        test('with smart gaps, a window put back beside the lone window of a tree gives it its outer gaps', () => {
            const { forest, screen } = forest_of([]);
            screen.smart_gaps = true;

            const top = Trees.add_tree(forest, 1, [monitorID(0), workspaceID(0)]);
            Trees.attach_branch(forest, top, 2, false);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(screen.work_area));
        });

        test('without smart gaps, a new tree is in the outer area', () => {
            const { forest, screen } = forest_of([]);
            const top = Trees.add_tree(forest, 1, [monitorID(0), workspaceID(0)]);
            assert.equal(top.smart_gapped, false);
            assert.deepEqual(top.area, new LayoutSizes(1).outer_area(screen.work_area));
        });

        test('a bigger outer gap moves every tree in from its edges, by the change on each side', () => {
            const { forest, branches } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            Trees.move_in(forest, 8);
            for (const branch of branches) assert.deepEqual(branch.area, at(8, 8, 984, 484));
        });

        test('a bigger outer gap leaves a smart-gapped tree where it is', () => {
            const { forest, branches } = forest_of([[0, 0]]);
            const top = branches[0]!;
            top.smart_gapped = true;
            const before = { ...top.area };

            Trees.move_in(forest, 8);
            assert.deepEqual(top.area, before);
        });

        test('the trees that smart gaps change are those of one window', () => {
            const { forest, branches } = forest_of([
                [0, 0],
                [0, 1],
            ]);
            forest.attach_window(1, 3, AUTO, false);
            assert.deepEqual([...Trees.lone_trees(forest)], [branches[1]]);
        });

        test('fitting a tree keeps the ratio of its top branch', () => {
            const { forest, branches } = forest_of([[0, 0]]);
            const top = branches[0]!;
            forest.attach_window(1, 2, AUTO, false);
            top.prev_ratio = 0.25;

            Trees.fit(forest, layout(forest), top);

            assert.equal(top.length_left, Math.round(0.25 * top.length()));
        });
    });

    describe('where a new window goes', () => {
        test('a new window goes beside the largest tilable window of the tree there, or into a new tree', () => {
            const { forest } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            const sizes = new Map([
                [1, 100],
                [2, 300],
            ]);
            const size_of = (w: number) => sizes.get(w) ?? null;

            assert.deepEqual(Trees.tile_target(forest, [monitorID(0), workspaceID(0)], size_of), {
                id: [0, 0],
                onto: 2,
            });
            sizes.delete(2);
            assert.equal(Trees.tile_target(forest, [monitorID(0), workspaceID(0)], size_of).onto, 1);
            assert.equal(Trees.tile_target(forest, [monitorID(0), workspaceID(1)], size_of).onto, null);
        });

        test('with workspaces only on the primary monitor, another monitor has its tree on its first workspace', () => {
            const { env, screen } = env_of([1, 2]);
            const forest = new Forest(env);
            forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(1), workspaceID(0)]);
            screen.workspaces_only_on_primary = true;

            assert.deepEqual(
                Trees.tile_target(forest, [monitorID(1), workspaceID(1)], () => 1),
                { id: [1, 0], onto: 1 },
            );
            assert.deepEqual(
                Trees.tile_target(forest, [monitorID(0), workspaceID(1)], () => 1),
                { id: [0, 1], onto: null },
            );
        });
    });

    describe('settle', () => {
        test('a window that moved on its own is tiled where it is now', () => {
            const { forest, top } = forest_with_one();
            forest.attach_window(1, 2, AUTO, false);
            // Two workspaces on, as one on would fit a workspace inserted before the tree
            const a = { name: 'A' };
            const c = { name: 'C' };
            const retiled: Array<number> = [];

            Trees.settle(
                forest,
                [
                    {
                        branch: top,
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
            const forest = new Forest(env);
            const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(1)]);
            const a = workspaces[0]!;
            workspaces.splice(1, 1);
            const retiled: Array<number> = [];

            Trees.settle(forest, [{ branch: top, index: -1, windows: [{ window: 1, workspace: a, index: 0 }] }], w =>
                retiled.push(w),
            );

            assert.equal(top.workspace, 0);
            assert.deepEqual(retiled, []);
        });

        test('and its windows are tiled there one by one, if a tree is there already', () => {
            const { env, workspaces } = env_of([1, 2]);
            const forest = new Forest(env);
            forest.create_toplevel(2, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
            const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(1)]);
            const a = workspaces[0]!;
            workspaces.splice(1, 1);
            const retiled: Array<number> = [];

            Trees.settle(
                forest,
                [
                    {
                        branch: top,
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
