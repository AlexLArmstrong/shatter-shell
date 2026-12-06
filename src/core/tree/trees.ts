import Mtk from 'gi://Mtk';

import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Forest, MoveBy } from './forest.js';
import type { Fork } from './fork.js';
import type { Layout, TabBar } from './node.js';

import { workspaceID } from '../common/ids.js';
import { lowest_unused_workspace } from '../desktop/monitor_changes.js';
import * as WorkspaceEvents from '../desktop/workspace_events.js';

export function fill_lone(forest: Forest, fork: Fork) {
    if (!fork.is_root || fork.right !== null || !forest.env.smart_gaps()) return;

    fork.set_area(tree_area(forest, fork.monitor, true));
    fork.smart_gapped = true;
}

export function tile_target(
    forest: Forest,
    id: MonitorWorkspaceID,
    size_of: (window: ShatterWindow) => number | null,
): { id: MonitorWorkspaceID; onto: ShatterWindow | null } {
    if (forest.env.workspaces_only_on_primary() && id[0] !== forest.env.primary_monitor()) {
        id = [id[0], workspaceID(0)];
    }

    const tree = forest.find_tree(id);
    return { id, onto: tree ? largest(forest, tree.root, size_of) : null };
}

export function largest(
    forest: Forest,
    fork: Fork,
    size_of: (window: ShatterWindow) => number | null,
): ShatterWindow | null {
    let largest: ShatterWindow | null = null;
    let largest_size = 0;

    for (const side of forest.iter(fork)) {
        if (!side.is_leaf()) continue;

        const window = side.inner.windows[0]!;
        const size = size_of(window);
        if (size !== null && size > largest_size) {
            largest = window;
            largest_size = size;
        }
    }

    return largest;
}

export function unused_workspace(forest: Forest, monitor: MonitorID, moving: ReadonlySet<Fork>): WorkspaceID {
    const occupied = [];
    for (const { root: tree } of forest.trees) {
        if (tree.monitor === monitor && !moving.has(tree)) occupied.push(tree.workspace);
    }

    const id = lowest_unused_workspace(occupied);
    const count = forest.env.workspaces.count();
    if (id + 1 < count) return workspaceID(id);

    forest.env.workspaces.append();
    return workspaceID(count);
}

export function move_tree(
    forest: Forest,
    layout: Layout,
    fork: Fork,
    monitor: MonitorID,
    workspace: WorkspaceID,
    work_area: Mtk.Rectangle,
) {
    if (!fork.is_root) return;

    fork.monitor = monitor;
    fork.workspace = workspace;
    fork.on_primary_display = forest.env.primary_monitor() === monitor;

    const outer = forest.env.sizes.outer_area(work_area);
    fork.set_area(outer.copy());
    fork.measure(layout, outer);
    fork.set_ratio(fork.length() / 2);
}

export function fit(forest: Forest, layout: Layout, fork: Fork) {
    fork.smart_gapped = forest.env.smart_gaps() && fork.right === null;
    fork.set_area(tree_area(forest, fork.monitor, fork.smart_gapped));
    fork.length_left = Math.round(fork.prev_ratio * fork.length());
    fork.measure(layout, fork.area);
}

function tree_area(forest: Forest, monitor: MonitorID, smart_gapped: boolean): Mtk.Rectangle {
    const work_area = forest.env.work_area(monitor);
    return smart_gapped ? work_area.copy() : forest.env.sizes.outer_area(work_area);
}

export function add_tree(forest: Forest, window: ShatterWindow, id: MonitorWorkspaceID): Fork {
    const smart_gapped = forest.env.smart_gaps();
    const fork = forest.add_tree(window, tree_area(forest, id[0], smart_gapped), id).root;
    forest.on_attach(window);
    fork.smart_gapped = smart_gapped;
    return fork;
}

export function unsmart(forest: Forest, fork: Fork) {
    if (!fork.is_root || !fork.smart_gapped) return;

    fork.smart_gapped = false;
    fork.set_area(tree_area(forest, fork.monitor, false));
}

export function move_in(forest: Forest, change: number) {
    for (const { root: fork } of forest.trees) {
        if (fork.smart_gapped) continue;

        fork.area.x += change;
        fork.area.y += change;
        fork.area.width -= change * 2;
        fork.area.height -= change * 2;
    }
}

export function* lone_trees(forest: Forest): Generator<Fork, void> {
    for (const { root: fork } of forest.trees) {
        if (fork.right === null) yield fork;
    }
}

export function settle(
    forest: Forest,
    trees: Array<WorkspaceEvents.TreeState<Fork, ShatterWindow, object>>,
    retile: (window: ShatterWindow) => void,
) {
    for (const event of WorkspaceEvents.analyze(trees)) {
        switch (event.kind) {
            case 'inserted': {
                const moves = event.trees.map(([fork, index]) => [fork, forest.env.workspaces.at(index)] as const);
                for (const [fork, workspace] of moves) {
                    if (workspace) fork.tree.workspace = workspace;
                }
                break;
            }

            case 'removed': {
                const fork = event.fork;
                if (fork.detached) break;

                const to = workspaceID(forest.env.workspaces.index_of(event.to));
                if (forest.find_tree([fork.monitor, to]) === null) {
                    fork.tree.workspace = event.to;
                    break;
                }

                for (const side of Array.from(forest.iter(fork))) {
                    if (!side.is_leaf()) continue;
                    for (const window of Array.from(side.inner.windows)) retile(window);
                }
                break;
            }

            case 'window_moved':
                retile(event.window);
                break;
        }
    }
}

export function release_all(forest: Forest): Array<TabBar> {
    const bars = [];
    for (const { root: tree } of forest.trees) {
        for (const side of forest.iter(tree)) {
            if (!side.is_leaf()) continue;
            for (const window of side.inner.windows) forest.on_detach(window);

            if (side.inner.bar) bars.push(side.inner.bar);
            side.inner.bar = null;
        }
    }

    return bars;
}

export function attach_window(
    forest: Forest,
    onto: ShatterWindow,
    window: ShatterWindow,
    place_by: MoveBy,
    stack_from_left: boolean,
): Fork | null {
    const fork = forest.attach_window(onto, window, place_by, stack_from_left);
    if (fork?.right) unsmart(forest, fork);
    return fork;
}

export function attach_fork(forest: Forest, fork: Fork, window: ShatterWindow, is_left: boolean) {
    forest.attach_fork(fork, window, is_left);
    unsmart(forest, fork);
}

export function detach(forest: Forest, fork: Fork, window: ShatterWindow, untiling: boolean): Fork | null {
    const reflow = forest.detach(fork, window, untiling);
    if (reflow) fill_lone(forest, reflow);
    return reflow;
}
