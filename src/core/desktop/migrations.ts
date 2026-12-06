import type { Forest } from '../tree/forest.js';
import type { Fork } from '../tree/fork.js';
import type { Layout } from '../tree/node.js';

import * as Trees from '../tree/trees.js';
import { type Migration, unchanged_monitors, workspace_on } from './monitor_changes.js';

export class Migrations {
    private readonly moving = new Set<Fork>();

    private readonly claimed: Set<MonitorID>;

    constructor(
        private readonly forest: Forest,
        plan: Iterable<Migration<Fork, MonitorID>>,
        changes: Map<MonitorID, MonitorID>,
    ) {
        this.claimed = unchanged_monitors(changes);

        for (const step of plan) {
            if (step.moved) this.moving.add(step.tree);
        }
    }

    apply(layout: Layout, { tree, monitor, work_area, moved }: Migration<Fork, MonitorID>): WorkspaceID {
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
