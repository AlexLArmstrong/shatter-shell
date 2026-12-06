import Mtk from 'gi://Mtk';

import type { LayoutSizes } from '../geometry/layout_sizes.js';

import * as Fork from './fork.js';
import { stack_insert, stack_remove } from './leaf.js';
import * as Node from './node.js';
import { Orientation } from './orientation.js';
import { place, place_by_keyboard } from './placement.js';
import { Tree, type WorkspaceList } from './tree.js';

export interface MoveByCursor {
    orientation: Orientation;
    swap: boolean;
}

interface MoveByKeyboard {
    src: Mtk.Rectangle;
}

interface MoveByAuto {
    auto: 0;
}

export type MoveBy = MoveByCursor | MoveByKeyboard | MoveByAuto;

/** A request to move a window into a new location. */
interface Request {
    parent: Fork.Fork;
    rect: Mtk.Rectangle;
}

/** What a forest needs from outside of it */
export interface TreeEnv {
    readonly workspaces: WorkspaceList;
    readonly sizes: LayoutSizes;
    /** Whether the window is managed */
    has_window(window: WindowId): boolean;
    has_focus(window: WindowId): boolean;
    primary_monitor(): MonitorID;
    work_area(monitor: MonitorID): Mtk.Rectangle;
    /** Whether a tree of one window fills its monitor's work area, without the outer gaps */
    smart_gaps(): boolean;
    workspaces_only_on_primary(): boolean;
    active_workspace(): object;
    /** Reports something that shouldn't have happened */
    warn(message: string): void;
}

/**
 * All the trees: their forks and leaves, and the leaf of every window, which it keeps consistent as
 * forks are attached, detached, created and deleted. What's done with the trees is in trees.ts,
 * tabs.ts, resize.ts and rearrange.ts.
 */
export class Forest {
    constructor(readonly env: TreeEnv) {}

    /** Where the last layout put each window, until it's moved there */
    requested: Map<WindowId, Request> = new Map();

    /** The tab bars that the last layout moved, until they're placed */
    stack_updates: Array<[Node.NodeLeaf, Fork.Fork]> = [];

    /** Every fork of every tree */
    forks: Set<Fork.Fork> = new Set();

    /** The top fork of every tree, so that finding a tree doesn't walk all of their forks */
    private readonly tops: Set<Fork.Fork> = new Set();

    /**
     * The leaf of every tiled window. The forks keep it up to date as they take and drop sides, as
     * do the stack functions of `node` as windows join and leave leaves, so it can't disagree with the
     * tree.
     */
    readonly leaves: Map<WindowId, Node.NodeLeaf> = new Map();

    parent_of(child: Fork.Fork): Fork.Fork | null {
        return child.parent;
    }

    /** The fork that holds the leaf of this window, if it's tiled */
    fork_of(window: WindowId): Fork.Fork | null {
        return this.leaves.get(window)?.parent ?? null;
    }

    is_tiled(window: WindowId): boolean {
        return this.fork_of(window) !== null;
    }

    /** The fork that holds both windows' leaves, if one does */
    siblings(a: WindowId, b: WindowId): Fork.Fork | null {
        const fork = this.fork_of(a);
        return fork !== null && fork === this.fork_of(b) ? fork : null;
    }

    /**
     * The window that shares a fork with `window` when both are leaves of one window without tabs, as
     * a window dropped on the other swaps with it
     */
    sibling_of(window: WindowId): WindowId | null {
        const fork = this.fork_of(window);
        if (!fork?.right) return null;

        const left = fork.left.lone_window();
        const right = fork.right.lone_window();
        if (left === null || right === null) return null;

        return left === window ? right : right === window ? left : null;
    }

    /** The fork, the tabbed leaf that holds a window, and whether it's the fork's left side */
    stack_of(window: WindowId): [Fork.Fork, Node.Node<Node.NodeLeaf>, boolean] | null {
        const fork = this.fork_of(window);
        if (!fork) return null;

        if (fork.left.is_in_stack(window)) return [fork, fork.left, true];
        if (fork.right?.is_in_stack(window)) return [fork, fork.right, false];
        return null;
    }

    /** The tab bar of the stack that a window is in, if it's in one */
    bar_of(window: WindowId): Node.TabBar | null {
        return this.stack_of(window)?.[1].inner.bar ?? null;
    }

    /** The tab bar of every leaf with tabs, of every tree */
    *bars(): Generator<Node.TabBar, void> {
        for (const tree of this.tops) {
            for (const side of this.iter(tree)) {
                if (side.is_leaf() && side.inner.bar) yield side.inner.bar;
            }
        }
    }

    /** Every tiled window, with the fork that holds its leaf */
    *tiled(): Generator<[WindowId, Fork.Fork], void> {
        for (const fork of this.forks) {
            for (const side of [fork.left, fork.right]) {
                if (side?.is_leaf()) {
                    for (const window of side.inner.entities) yield [window, fork];
                }
            }
        }
    }

    /**
     * The callback to execute when a window starts being tiled. It isn't called when a tiled window
     * only moves to another place in the tree.
     */
    on_attach: (window: WindowId) => void = () => {};

    /** Likewise for detachments */
    on_detach: (child: WindowId) => void = () => {};

    /**
     * Puts a window back on a side of a fork, as when it's shown again after being minimized. A
     * fork with two sides moves them into a new fork on the other side, lined up and split as
     * they were, and turns to fit its area, which undoes what {@link detach} did when it left.
     */
    attach_fork(fork: Fork.Fork, window: WindowId, is_left: boolean) {
        const node = Node.Node.window(window);

        if (fork.right) {
            const orientation = fork.orientation;
            const ratio = fork.length_left / fork.length();

            fork.rebalance_orientation();
            fork.orientation_changed = false;
            fork.set_ratio(fork.length() / 2);

            const area = is_left ? fork.area_of_right(this.env.sizes) : fork.area_of_left(this.env.sizes);
            const sides = this.create_fork(fork.left, fork.right, area, fork.tree, orientation);
            sides.set_ratio(Math.round(ratio * sides.length()));

            if (is_left) {
                fork.right = Node.Node.fork(sides);
                fork.left = node;
            } else {
                fork.left = Node.Node.fork(sides);
                fork.right = node;
            }
        } else if (is_left) {
            fork.right = fork.left;
            fork.left = node;
        } else {
            fork.right = node;
        }

        this.on_attach(window);
    }

    attach_stack(stack: Node.NodeLeaf, fork: Fork.Fork, new_id: WindowId, stack_from_left: boolean): Fork.Fork | null {
        const container = stack.bar;
        if (container) {
            if (this.env.has_window(new_id)) {
                this.on_attach(new_id);
                stack_insert(stack, new_id, stack_from_left);

                if (this.env.has_focus(new_id)) {
                    container.activate(new_id);
                }

                return fork;
            } else {
                this.env.warn('attempted to attach window to stack that does not exist');
            }
        } else {
            this.env.warn('attempted to attach to stack that does not exist');
        }

        return null;
    }

    /**
     * Attaches a `new` window beside the window `onto`: into its stack, if it's in one, or else beside
     * it, in a new fork of the two that takes its side, which `place_by` turns and orders. Beside the
     * lone window of a tree, the new one takes the empty side of the top fork instead.
     */
    attach_window(onto_id: WindowId, new_id: WindowId, place_by: MoveBy, stack_from_left: boolean): Fork.Fork | null {
        const fork = this.fork_of(onto_id);
        if (!fork) return null;

        const on_left = fork.left.has(onto_id);
        const side = on_left ? fork.left : fork.right;
        if (!side?.is_leaf()) return null;

        if (side.inner.tabbed) return this.attach_stack(side.inner, fork, new_id, stack_from_left);

        const leaf = Node.Node.window(new_id);
        if (on_left && !fork.right) {
            fork.right = leaf;
            fork.set_ratio(fork.length() / 2);
            if ('src' in place_by) place_by_keyboard(fork, place_by.src);
        } else {
            const area = on_left ? fork.area_of_left(this.env.sizes) : fork.area_of_right(this.env.sizes);
            const split = this.create_fork(side, leaf, area, fork.tree);
            if (on_left) {
                fork.left = Node.Node.fork(split);
            } else {
                fork.right = Node.Node.fork(split);
            }
            place(split, place_by);
        }

        this.on_attach(new_id);
        return fork;
    }

    connect_on_attach(callback: (window: WindowId) => void): this {
        this.on_attach = callback;
        return this;
    }

    connect_on_detach(callback: (child: WindowId) => void): this {
        this.on_detach = callback;
        return this;
    }

    /** Creates a fork, lined up as `orientation` says, or else to fit `area` */
    create_fork(
        left: Node.Node,
        right: Node.Node | null,
        area: Mtk.Rectangle,
        root: Tree,
        orientation: Orientation = area.width > area.height ? Orientation.HORIZONTAL : Orientation.VERTICAL,
    ): Fork.Fork {
        const fork = new Fork.Fork(left, right, area, root, this.leaves, orientation);
        this.forks.add(fork);
        return fork;
    }

    add_tree(window: WindowId, area: Mtk.Rectangle, id: MonitorWorkspaceID): Fork.Fork {
        const workspace = this.env.workspaces.at(id[1]) ?? this.env.active_workspace();
        const on_primary = this.env.primary_monitor() === id[0];
        const root = new Tree(id[0], workspace, on_primary, this.env.workspaces);
        const fork = this.create_fork(Node.Node.window(window), null, area, root);
        fork.is_root = true;
        this.tops.add(fork);

        return fork;
    }

    /** Removes a fork that has left the tree */
    delete_fork(fork: Fork.Fork) {
        this.forks.delete(fork);
        this.tops.delete(fork);
        fork.leave();
    }

    /** Detaches a window from its fork, and reshapes the tree, returning the fork to lay out again */
    detach(fork: Fork.Fork, window: WindowId, untiling: boolean): Fork.Fork | null {
        if (fork.detached) return null;

        // The fork which has been modified, and requires rebalancing
        let reflow_fork: Fork.Fork | null = null,
            // A window that only leaves a stack needs no rebalance of the fork
            stack_detach = false;

        const parent = this.parent_of(fork);
        const on_left = fork.left.has(window);
        const side = on_left ? fork.left : fork.right?.has(window) ? fork.right : null;

        if (side?.is_leaf() && side.inner.entities.length > 1) {
            // The window only leaves its stack, which keeps its place in the tree
            reflow_fork = fork;
            stack_detach = true;
            stack_remove(side.inner, window);
        } else if (side?.is_leaf()) {
            // The leaf leaves the tree along with its last window, whether or not it has tabs
            side.inner.bar?.destroy();
            side.inner.bar = null;

            if (on_left) {
                if (parent && fork.right) {
                    reflow_fork = this.reassign_child_to_parent(fork, parent, fork.right);
                } else if (fork.right) {
                    reflow_fork = fork;
                    switch (fork.right.inner.kind) {
                        case Node.NodeKind.FORK:
                            this.reassign_children_to_parent(fork, fork.right.inner.fork);
                            break;
                        default:
                            const detached = fork.right;
                            fork.left = detached;
                            fork.right = null;
                    }
                } else {
                    this.delete_fork(fork);
                }
            } else if (parent) {
                reflow_fork = this.reassign_child_to_parent(fork, parent, fork.left);
            } else {
                reflow_fork = fork;

                switch (fork.left.inner.kind) {
                    case Node.NodeKind.FORK:
                        this.reassign_children_to_parent(fork, fork.left.inner.fork);
                        break;
                    default:
                        fork.right = null;
                        break;
                }
            }
        }

        if (untiling) this.on_detach(window);

        // A fork left with one side turns to fit its area, for the window that joins it next. One
        // that still has two keeps them lined up as they were.
        if (reflow_fork && !stack_detach && reflow_fork.right === null) {
            reflow_fork.rebalance_orientation();
        }

        return reflow_fork;
    }

    /** The top fork of every tree, which is the one fork that may have a single child */
    toplevels(): IterableIterator<Fork.Fork> {
        return this.tops.values();
    }

    /** Finds the top fork of the tree on a monitor and workspace */
    find_tree([src_mon, src_work]: MonitorWorkspaceID): Fork.Fork | null {
        for (const fork of this.toplevels()) {
            if (fork.monitor == src_mon && fork.tree.is_on(src_work)) return fork;
        }

        return null;
    }

    /** Walks the tree starting at a given fork. */
    *iter(start: Fork.Fork) {
        let fork: Fork.Fork | undefined = start.detached ? undefined : start;
        const forks = Array.from<Fork.Fork>({ length: 2 });

        while (fork) {
            {
                if (fork.left.inner.kind === Node.NodeKind.FORK) {
                    const child = fork.left.inner.fork;
                    if (!child.detached) forks.push(child);
                }
                yield fork.left;
            }

            if (fork.right) {
                if (fork.right.inner.kind === Node.NodeKind.FORK) {
                    const child = fork.right.inner.fork;
                    if (!child.detached) forks.push(child);
                }
                yield fork.right;
            }

            fork = forks.pop()!;
        }
    }

    /**
     * The layout that measures the trees with these sizes and settings, and keeps where their windows
     * go in {@link requested}, and which tab bars need placing again in {@link stack_updates}
     */
    layout(base: Pick<Node.Layout, 'gap_inner_half' | 'tab_height' | 'manually_moved'>): Node.Layout {
        return {
            gap_inner_half: base.gap_inner_half,
            tab_height: () => base.tab_height(),
            manually_moved: () => base.manually_moved(),
            place: (window, parent, rect) => this.record(window, parent, rect),
            restack: (leaf, parent) => {
                this.stack_updates.push([leaf, parent]);
            },
        };
    }

    private record(window_id: WindowId, parent: Fork.Fork, rect: Mtk.Rectangle) {
        this.requested.set(window_id, {
            parent: parent,
            rect: rect,
        });
    }

    private reassign_child_to_parent(child: Fork.Fork, parent: Fork.Fork, side: Node.Node): Fork.Fork | null {
        if (parent.detached) return null;

        if (parent.left.is_fork(child)) {
            parent.left = side;
        } else {
            parent.right = side;
        }

        this.delete_fork(child);

        return parent;
    }

    reassign_to_parent(child: Fork.Fork, reassign: Node.Node) {
        const p_fork = this.parent_of(child);
        if (p_fork) {
            if (p_fork.left.is_fork(child)) {
                p_fork.left = reassign;
            } else {
                p_fork.right = reassign;
            }

            this.delete_fork(child);
        }
    }

    /**
     * Moves the sides of a child fork up to its parent, which takes the child's place, along with
     * how the child had them lined up and split
     */
    private reassign_children_to_parent(p_fork: Fork.Fork, c_fork: Fork.Fork) {
        if (c_fork.detached) {
            this.env.warn(`Fork(${c_fork.id}) does not exist`);
            return;
        }

        const ratio = c_fork.length_left / c_fork.length();

        p_fork.left = c_fork.left;
        p_fork.right = c_fork.right;
        p_fork.orientation = c_fork.orientation;
        p_fork.orientation_changed = false;
        p_fork.set_ratio(Math.round(ratio * p_fork.length()));

        this.delete_fork(c_fork);
    }
}
