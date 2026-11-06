import type { Branch } from '../tree/branch.js';
import type { Forest } from '../tree/forest.js';
import type { Layout } from '../tree/node.js';

import * as Trees from '../tree/trees.js';
import { type Migration, unchanged_monitors, workspace_on } from './monitor_changes.js';

/**
 * Moving the trees where a plan says, one at a time, after monitors were added or removed. The trees
 * that move to another monitor don't count as occupying their workspaces, so that each one can take
 * the lowest workspace that's free where it goes. They stay on their workspaces until their turn, so
 * that their windows still agree with them while the trees before them move.
 */
export class Migrations {
    /** The trees that move to another monitor, and haven't been moved yet */
    private readonly moving = new Set<Branch>();

    /** The monitors that already have a tree on their first workspace */
    private readonly claimed: Set<MonitorID>;

    constructor(
        private readonly forest: Forest,
        plan: Iterable<Migration<Branch, MonitorID>>,
        changes: Map<MonitorID, MonitorID>,
    ) {
        this.claimed = unchanged_monitors(changes);

        // Only moving trees give up their workspace. The others still occupy theirs.
        for (const step of plan) {
            if (step.moved) this.moving.add(step.tree);
        }
    }

    /**
     * Moves the tree of one step of the plan, and returns the workspace it's on now. A tree that stays
     * on its monitor keeps its workspace, unless that workspace has been removed, and then it takes a
     * free one.
     */
    apply(layout: Layout, { tree, monitor, work_area, moved }: Migration<Branch, MonitorID>): WorkspaceID {
        const unused = (monitor: MonitorID) => Trees.unused_workspace(this.forest, monitor, this.moving);
        const workspace = moved
            ? workspace_on(monitor, this.claimed, unused)
            : tree.workspace === -1
              ? unused(monitor)
              : tree.workspace;

        this.moving.delete(tree);
        Trees.move_tree(this.forest, layout, tree, monitor, workspace, work_area);

        return workspace;
    }
}
