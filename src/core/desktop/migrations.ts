import type { Branch } from '../tree/branch.js';
import type { Forest } from '../tree/forest.js';
import type { Layout } from '../tree/node.js';

import * as Trees from '../tree/trees.js';
import { type Migration, unchanged_monitors, workspace_on } from './monitor_changes.js';

/**
 * Moving the trees where a plan says, one at a time, after monitors were added or removed. The trees
 * that move to another monitor give up their workspaces first, so that each one can take the lowest
 * workspace that's free where it goes.
 */
export class Migrations {
    /** The trees of the plan that haven't been moved yet, which don't occupy their workspaces */
    private readonly moving = new Set<Branch>();

    /** The monitors that already have a tree on their first workspace */
    private readonly claimed: Set<MonitorID>;

    constructor(
        private readonly forest: Forest,
        plan: Iterable<Migration<Branch, MonitorID>>,
        changes: Map<MonitorID, MonitorID>,
    ) {
        this.claimed = unchanged_monitors(changes);

        for (const step of plan) {
            if (step.moved) step.tree.workspace = 0;
            this.moving.add(step.tree);
        }
    }

    /** Moves the tree of one step of the plan, and returns the workspace it's on now */
    apply(layout: Layout, { tree, monitor, work_area, moved }: Migration<Branch, MonitorID>): WorkspaceID {
        const workspace = moved
            ? workspace_on(monitor, this.claimed, monitor => Trees.unused_workspace(this.forest, monitor, this.moving))
            : tree.workspace;

        this.moving.delete(tree);
        Trees.move_tree(this.forest, layout, tree, monitor, workspace, work_area);

        return workspace;
    }
}
