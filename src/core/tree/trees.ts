/**
 * The trees of a forest as a whole, one on each monitor and workspace: starting them, fitting them to
 * their monitors with or without smart gaps, moving them to other monitors and workspaces, where a new
 * window goes among them, and bringing them up to date with what happened to the workspaces
 */

import type { Branch } from './branch.js';
import type { Forest, MoveBy } from './forest.js';
import type { Layout, TabBar } from './node.js';

import { workspaceID } from '../common/ids.js';
import { lowest_unused_workspace } from '../desktop/monitor_changes.js';
import * as WorkspaceEvents from '../desktop/workspace_events.js';
import { copy_rect, type Rect } from '../geometry/geom.js';

/** With smart gaps, gives a tree that's left with one window all of its work area */
export function fill_lone(forest: Forest, branch: Branch) {
    if (!branch.is_toplevel || branch.right !== null || !forest.env.smart_gaps()) return;

    branch.set_area(tree_area(forest, branch.monitor, true));
    branch.smart_gapped = true;
}

/**
 * Where a window is tiled on a monitor and workspace: beside the largest window of the tree there,
 * or in a new tree. A monitor that isn't the primary one, when only the primary one has
 * workspaces, has its tree on its first workspace.
 */
export function tile_target(
    forest: Forest,
    id: MonitorWorkspaceID,
    size_of: (window: WindowId) => number | null,
): { id: MonitorWorkspaceID; onto: WindowId | null } {
    if (forest.env.workspaces_only_on_primary() && id[0] !== forest.env.primary_monitor()) {
        id = [id[0], workspaceID(0)];
    }

    const tree = forest.find_toplevel(id);
    return { id, onto: tree ? largest(forest, tree, size_of) : null };
}

/**
 * The largest window of a tree, as `size_of` measures it, of the first window of each leaf
 *
 * @param size_of The size of a window, or null if it may not be tiled
 */
export function largest(forest: Forest, branch: Branch, size_of: (window: WindowId) => number | null): WindowId | null {
    let largest: WindowId | null = null;
    let largest_size = 0;

    for (const side of forest.iter(branch)) {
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
export function unused_workspace(forest: Forest, monitor: MonitorID, moving: ReadonlySet<Branch>): WorkspaceID {
    const occupied = [];
    for (const tree of forest.toplevels()) {
        if (tree.monitor === monitor && !moving.has(tree)) occupied.push(tree.workspace);
    }

    const id = lowest_unused_workspace(occupied);
    const count = forest.env.workspaces.count();
    if (id + 1 < count) return workspaceID(id);

    forest.env.workspaces.append();
    return workspaceID(count);
}

/**
 * Moves a tree to a monitor and workspace, and lays it out in the outer area of `work_area`, with
 * its top branch split in half again
 */
export function move_tree(
    forest: Forest,
    layout: Layout,
    branch: Branch,
    monitor: MonitorID,
    workspace: WorkspaceID,
    work_area: Rect,
) {
    if (!branch.is_toplevel) return;

    branch.monitor = monitor;
    branch.workspace = workspace;
    branch.on_primary_display = forest.env.primary_monitor() === monitor;

    const outer = forest.env.sizes.outer_area(work_area);
    branch.set_area(copy_rect(outer));
    branch.measure(layout, outer);
    branch.set_ratio(branch.length() / 2);
}

/**
 * Fits a tree to its monitor's work area, keeping the ratio of its top branch. With smart gaps, a
 * tree of one window fills the work area, without the outer gaps.
 */
export function fit(forest: Forest, layout: Layout, branch: Branch) {
    branch.smart_gapped = forest.env.smart_gaps() && branch.right === null;
    branch.set_area(tree_area(forest, branch.monitor, branch.smart_gapped));
    branch.length_left = Math.round(branch.prev_ratio * branch.length());
    branch.measure(layout, branch.area);
}

/** The area of a tree on a monitor: all of its work area with smart gaps, or else its outer area */
function tree_area(forest: Forest, monitor: MonitorID, smart_gapped: boolean): Rect {
    const work_area = forest.env.work_area(monitor);
    return smart_gapped ? copy_rect(work_area) : forest.env.sizes.outer_area(work_area);
}

/** Starts a tree of one window on a monitor and workspace, without outer gaps if smart gaps are on */
export function add_tree(forest: Forest, window: WindowId, id: MonitorWorkspaceID): Branch {
    const smart_gapped = forest.env.smart_gaps();
    const branch = forest.create_toplevel(window, tree_area(forest, id[0], smart_gapped), id);
    forest.on_attach(window);
    branch.smart_gapped = smart_gapped;
    return branch;
}

/** Gives a tree without outer gaps its gaps back, as it's about to have, or has, two windows */
export function unsmart(forest: Forest, branch: Branch) {
    if (!branch.is_toplevel || !branch.smart_gapped) return;

    branch.smart_gapped = false;
    branch.set_area(tree_area(forest, branch.monitor, false));
}

/**
 * Moves every tree `change` pixels further in from its monitor's edges, as the outer gap grew. A
 * smart-gapped tree has no outer gap, so it stays.
 */
export function move_in(forest: Forest, change: number) {
    for (const branch of forest.toplevels()) {
        if (branch.smart_gapped) continue;

        branch.area.x += change;
        branch.area.y += change;
        branch.area.width -= change * 2;
        branch.area.height -= change * 2;
    }
}

/** The trees of one window, which are the ones that smart gaps change */
export function* lone_trees(forest: Forest): Generator<Branch, void> {
    for (const branch of forest.toplevels()) {
        if (branch.right === null) yield branch;
    }
}

/**
 * Brings every tree up to date with what happened to the workspaces, as workspace_events.ts works it
 * out. A tree whose workspace was removed moves whole where its windows went, unless a tree is there.
 *
 * @param retile Tiles a window where it is now, in order with the other changes
 */
export function settle(
    forest: Forest,
    trees: Array<WorkspaceEvents.TreeState<Branch, WindowId, object>>,
    retile: (window: WindowId) => void,
) {
    for (const event of WorkspaceEvents.analyze(trees)) {
        switch (event.kind) {
            case 'inserted': {
                // Every target is looked up before any tree moves, as they move along a chain
                const moves = event.trees.map(([branch, index]) => [branch, forest.env.workspaces.at(index)] as const);
                for (const [branch, workspace] of moves) {
                    if (workspace) branch.root.workspace = workspace;
                }
                break;
            }

            case 'removed': {
                const branch = event.branch;
                if (branch.detached) break;

                const to = workspaceID(forest.env.workspaces.index_of(event.to));
                if (forest.find_toplevel([branch.monitor, to]) === null) {
                    branch.root.workspace = event.to;
                    break;
                }

                for (const side of Array.from(forest.iter(branch))) {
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

/** Untiles every window as auto-tiling stops, and returns the tab bars for the caller to destroy */
export function release_all(forest: Forest): Array<TabBar> {
    const bars = [];
    for (const tree of forest.toplevels()) {
        for (const side of forest.iter(tree)) {
            if (!side.is_leaf()) continue;
            for (const window of side.inner.entities) forest.on_detach(window);

            if (side.inner.bar) bars.push(side.inner.bar);
            side.inner.bar = null;
        }
    }

    return bars;
}

/**
 * Attaches a window beside another, as Forest.attach_window does, and gives a tree that now has two
 * windows its outer gaps back
 */
export function attach_window(
    forest: Forest,
    onto: WindowId,
    window: WindowId,
    place_by: MoveBy,
    stack_from_left: boolean,
): Branch | null {
    const branch = forest.attach_window(onto, window, place_by, stack_from_left);
    if (branch?.right) unsmart(forest, branch);
    return branch;
}

/**
 * Attaches a window to a side of a branch, as Forest.attach_branch does, and takes the smart gaps
 * from its tree, which now holds more than one window
 */
export function attach_branch(forest: Forest, branch: Branch, window: WindowId, is_left: boolean) {
    forest.attach_branch(branch, window, is_left);
    unsmart(forest, branch);
}

/**
 * Detaches a window, as Forest.detach does, and with smart gaps gives a tree that's left with one
 * window all of its work area
 */
export function detach(forest: Forest, branch: Branch, window: WindowId, untiling: boolean): Branch | null {
    const reflow = forest.detach(branch, window, untiling);
    if (reflow) fill_lone(forest, reflow);
    return reflow;
}
