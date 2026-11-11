import type { Branch } from './branch.js';
import type { Forest, TreeEnv } from './forest.js';
import type { Layout } from './node.js';

import { copy_rect, type Rect } from './geom.js';
import { workspaceID } from './ids.js';
import { lowest_unused_workspace } from './monitor_changes.js';
import * as WorkspaceEvents from './workspace_events.js';

/**
 * The trees of a forest as a whole, one on each monitor and workspace: starting them, fitting them to
 * their monitors with or without smart gaps, moving them to other monitors and workspaces, where a new
 * window goes among them, and bringing them up to date with what happened to the workspaces
 */
export class Trees {
    constructor(
        private readonly forest: Forest,
        private readonly env: TreeEnv,
    ) {}

    /** With smart gaps, gives a tree that's left with one window all of its work area */
    fill_lone(branch: Branch) {
        if (!branch.is_toplevel || branch.right !== null || !this.env.smart_gaps()) return;

        branch.set_area(this.tree_area(branch.monitor, true));
        branch.smart_gapped = true;
    }

    /**
     * Where a window is tiled on a monitor and workspace: beside the largest window of the tree there,
     * or in a new tree. A monitor that isn't the primary one, when only the primary one has
     * workspaces, has its tree on its first workspace.
     */
    tile_target(
        id: MonitorWorkspaceID,
        size_of: (window: WindowId) => number | null,
    ): { id: MonitorWorkspaceID; onto: WindowId | null } {
        if (this.env.workspaces_only_on_primary() && id[0] !== this.env.primary_monitor()) {
            id = [id[0], workspaceID(0)];
        }

        const tree = this.forest.find_toplevel(id);
        return { id, onto: tree ? this.largest(tree, size_of) : null };
    }

    /**
     * The largest window of a tree, as `size_of` measures it, of the first window of each leaf
     *
     * @param size_of The size of a window, or null if it may not be tiled
     */
    largest(branch: Branch, size_of: (window: WindowId) => number | null): WindowId | null {
        let largest: WindowId | null = null;
        let largest_size = 0;

        for (const side of this.forest.iter(branch)) {
            if (!side.is_leaf()) continue;

            const window = side.inner.entities[0]!;
            const size = size_of(window);
            if (size !== null && size > largest_size) {
                largest = window;
                largest_size = size;
            }
        }

        return largest;
    }

    /**
     * The workspace on `monitor` for a tree that moves there: the lowest one without a tree that
     * stays. When that's the last workspace or none yet, it's a new one after the last.
     *
     * @param moving The trees being migrated that haven't moved yet, which don't occupy their workspaces
     */
    unused_workspace(monitor: MonitorID, moving: ReadonlySet<Branch>): WorkspaceID {
        const occupied = [];
        for (const tree of this.forest.toplevels()) {
            if (tree.monitor === monitor && !moving.has(tree)) occupied.push(tree.workspace);
        }

        const id = lowest_unused_workspace(occupied);
        const count = this.env.workspaces.count();
        if (id + 1 < count) return workspaceID(id);

        this.env.workspaces.append();
        return workspaceID(count);
    }

    /**
     * Moves a tree to a monitor and workspace, and lays it out in the outer area of `work_area`, with
     * its top branch split in half again
     */
    move_tree(layout: Layout, branch: Branch, monitor: MonitorID, workspace: WorkspaceID, work_area: Rect) {
        if (!branch.is_toplevel) return;

        branch.monitor = monitor;
        branch.workspace = workspace;
        branch.on_primary_display = this.env.primary_monitor() === monitor;

        const outer = this.env.sizes.outer_area(work_area);
        branch.set_area(copy_rect(outer));
        branch.measure(layout, outer);
        branch.set_ratio(branch.length() / 2);
    }

    /**
     * Fits a tree to its monitor's work area, keeping the ratio of its top branch. With smart gaps, a
     * tree of one window fills the work area, without the outer gaps.
     */
    fit(layout: Layout, branch: Branch) {
        branch.smart_gapped = this.env.smart_gaps() && branch.right === null;
        branch.set_area(this.tree_area(branch.monitor, branch.smart_gapped));
        branch.length_left = Math.round(branch.prev_ratio * branch.length());
        branch.measure(layout, branch.area);
    }

    /**
     * The area of a tree on a monitor: all of its work area when smart gaps leave out the outer gaps,
     * and the outer area within the gaps otherwise
     */
    private tree_area(monitor: MonitorID, smart_gapped: boolean): Rect {
        const work_area = this.env.work_area(monitor);
        return smart_gapped ? copy_rect(work_area) : this.env.sizes.outer_area(work_area);
    }

    /** Starts a tree of one window on a monitor and workspace, without outer gaps if smart gaps are on */
    add_tree(window: WindowId, id: MonitorWorkspaceID): Branch {
        const smart_gapped = this.env.smart_gaps();
        const branch = this.forest.create_toplevel(window, this.tree_area(id[0], smart_gapped), id);
        this.forest.on_attach(window);
        branch.smart_gapped = smart_gapped;
        return branch;
    }

    /** Gives a tree without outer gaps its gaps back, as it's about to have, or has, two windows */
    unsmart(branch: Branch) {
        if (!branch.is_toplevel || !branch.smart_gapped) return;

        branch.smart_gapped = false;
        branch.set_area(this.tree_area(branch.monitor, false));
    }

    /**
     * Moves every tree `change` pixels further in from its monitor's edges, as the outer gap grew. A
     * smart-gapped tree has no outer gap, so it stays.
     */
    move_in(change: number) {
        for (const branch of this.forest.toplevels()) {
            if (branch.smart_gapped) continue;

            branch.area.x += change;
            branch.area.y += change;
            branch.area.width -= change * 2;
            branch.area.height -= change * 2;
        }
    }

    /** The trees of one window, which are the ones that smart gaps change */
    *lone_trees(): Generator<Branch, void> {
        for (const branch of this.forest.toplevels()) {
            if (branch.right === null) yield branch;
        }
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which workspace_events.ts
     * works out from where the trees' windows are now. A tree whose workspace was removed moves whole
     * to where its windows went, if no tree is there yet, and its windows are tiled there otherwise.
     * Running it again changes nothing.
     *
     * @param trees Where every tree is, and where each of its windows is now
     * @param retile Tiles a window on the workspace where it is now, which is called in order with
     *     the other changes
     */
    settle(trees: Array<WorkspaceEvents.TreeState<Branch, WindowId, object>>, retile: (window: WindowId) => void) {
        for (const event of WorkspaceEvents.analyze(trees)) {
            switch (event.kind) {
                case 'inserted': {
                    // Every target is looked up before any tree moves, as they move along a chain
                    const moves = event.trees.map(
                        ([branch, index]) => [branch, this.env.workspaces.at(index)] as const,
                    );
                    for (const [branch, workspace] of moves) {
                        if (workspace) branch.root.workspace = workspace;
                    }
                    break;
                }

                case 'removed': {
                    const branch = event.branch;
                    if (branch.detached) break;

                    const to = workspaceID(this.env.workspaces.index_of(event.to));
                    if (this.forest.find_toplevel([branch.monitor, to]) === null) {
                        branch.root.workspace = event.to;
                        break;
                    }

                    for (const side of Array.from(this.forest.iter(branch))) {
                        if (!side.is_leaf()) continue;
                        for (const window of Array.from(side.inner.entities)) retile(window);
                    }
                    break;
                }

                case 'window_moved':
                    retile(event.window);
                    break;
            }
        }
    }
}
