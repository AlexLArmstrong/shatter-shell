import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Rect } from '../../../src/core/geometry/geom.js';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { Migrations } from '../../../src/core/desktop/migrations.js';
import { type MonitorInfo, plan_migrations } from '../../../src/core/desktop/monitor_changes.js';
import { LayoutSizes } from '../../../src/core/geometry/layout_sizes.js';
import { Forest, type TreeEnv } from '../../../src/core/tree/forest.js';

const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const info = (x: number): MonitorInfo => ({ area: at(x, 0, 1000, 500), ws: at(x, 0, 1000, 500) });

/** A forest with workspaces A, B and C, with a tree of one window on each monitor and workspace in `trees` */
function forest_of(trees: Array<[monitor: number, workspace: number]>) {
    const workspaces: Array<object> = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    const env: TreeEnv = {
        workspaces: {
            index_of: w => workspaces.indexOf(w),
            at: i => workspaces[i] ?? null,
            count: () => workspaces.length,
            append: () => workspaces.push({ name: `${workspaces.length}` }),
        },
        sizes: new LayoutSizes(1),
        has_window: () => true,
        has_focus: () => false,
        primary_monitor: () => monitorID(0),
        work_area: () => at(0, 0, 1000, 500),
        smart_gaps: () => false,
        workspaces_only_on_primary: () => false,
        active_workspace: () => workspaces[0]!,
        warn: () => {},
    };
    const forest = new Forest(env);
    const branches = trees.map(([m, w], i) =>
        forest.create_toplevel(i + 1, at(0, 0, 1000, 500), [monitorID(m), workspaceID(w)]),
    );
    const layout = forest.layout({ gap_inner_half: 0, tab_height: () => 0, manually_moved: () => false });
    return { forest, branches, layout, workspaces };
}

describe('Migrations', () => {
    test('the trees of a removed monitor take the free workspaces of the one they go to', () => {
        // Monitor 1 is removed. Its trees on workspaces 0 and 1 go to monitor 0, whose tree stays on 0.
        const { forest, branches, layout } = forest_of([
            [0, 0],
            [1, 0],
            [1, 1],
        ]);
        const [stays, first, second] = branches;
        const changes = new Map([
            [monitorID(0), monitorID(0)],
            [monitorID(1), monitorID(0)],
        ]);
        const plan = plan_migrations(branches, changes, new Map([[monitorID(0), info(0)]]));
        const migrations = new Migrations(forest, plan, changes);

        const workspaces = plan.map(step => migrations.apply(layout, step));

        assert.deepEqual(workspaces, [0, 1, 3]);
        assert.equal(stays!.workspace, 0);
        assert.equal(first!.monitor, 0);
        assert.equal(first!.workspace, 1);
        assert.equal(second!.workspace, 3);
    });

    test('a moving tree keeps its workspace until its turn, but leaves it free for the others', () => {
        // Monitor 1's trees on workspaces 1 and 2 move to monitor 0, which keeps none of its trees
        const { forest, branches, layout } = forest_of([
            [1, 1],
            [1, 2],
        ]);
        const [first, second] = branches;
        const changes = new Map([[monitorID(1), monitorID(0)]]);
        const plan = plan_migrations(branches, changes, new Map([[monitorID(0), info(0)]]));
        const migrations = new Migrations(forest, plan, changes);

        assert.equal(first!.workspace, 1);
        assert.equal(second!.workspace, 2);

        // The first tree to arrive on a monitor whose trees didn't stay gets its first workspace
        assert.equal(migrations.apply(layout, plan[0]!), 0);
        // The waiting tree is still where its windows are
        assert.equal(second!.workspace, 2);
        assert.equal(migrations.apply(layout, plan[1]!), 1);
    });

    test('a tree that stays on its monitor, but whose workspace was removed, takes a free one', () => {
        // Workspace B is removed before the trees settled, and monitor 1 is added, which moves nothing
        const { forest, branches, layout, workspaces } = forest_of([
            [0, 0],
            [0, 1],
        ]);
        const [, orphan] = branches;
        workspaces.splice(1, 1);
        assert.equal(orphan!.workspace, -1);

        const changes = new Map([[monitorID(0), monitorID(0)]]);
        const plan = plan_migrations(branches, changes, new Map([[monitorID(0), info(0)]]));
        const migrations = new Migrations(forest, plan, changes);

        // Workspace 1 is the last one, which is kept empty, so a workspace is added for it
        assert.deepEqual(
            plan.map(step => migrations.apply(layout, step)),
            [0, 2],
        );
        assert.equal(orphan!.workspace, 2);
    });
});
