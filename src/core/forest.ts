import type { Rect } from './geom.js';
import type { LayoutSizes } from './layout_sizes.js';

import * as arena from './arena.js';
import * as Fork from './fork.js';
import * as geom from './geom.js';
import { stack_insert, stack_remove } from './leaf.js';
import * as Node from './node.js';
import { Orientation } from './orientation.js';
import { Err, Ok, type Result } from './result.js';
import { Root, type WorkspaceList } from './root.js';
import { Tabs } from './tabs.js';
import { Trees } from './trees.js';

const { Arena } = arena;

export interface MoveByCursor {
    orientation: Orientation;
    swap: boolean;
}

interface MoveByKeyboard {
    src: Rect;
}

interface MoveByAuto {
    auto: 0;
}

export type MoveBy = MoveByCursor | MoveByKeyboard | MoveByAuto;

/** A request to move a window into a new location. */
interface Request {
    parent: Fork.Fork;
    rect: Rect;
}

/** A collection of forks separated into trees
 *
 * Each display on each workspace has their own unique tree. A tree is a
 * collection of starting from an uppermost fork, and branching into
 * deeply-nested sub-forks.
 *
 * Each fork represents two nodes and an orientation, whereby a node may either
 * be a window or another fork. As windows are attached to other windows,
 * forks will be dynamically removed and created to accomodate the new
 * arrangement.
 */
/** What a forest needs from outside of it */
export interface TreeEnv {
    readonly workspaces: WorkspaceList;
    readonly tabs: Node.TabBars;
    readonly sizes: LayoutSizes;
    /** Whether the window is managed */
    has_window(window: WindowId): boolean;
    /** Whether the window has the keyboard focus */
    has_focus(window: WindowId): boolean;
    primary_monitor(): MonitorID;
    /** The part of a monitor that windows may use, on the active workspace */
    work_area(monitor: MonitorID): Rect;
    /** Whether a tree of one window fills its monitor's work area, without the outer gaps */
    smart_gaps(): boolean;
    /** Whether only the primary monitor has workspaces, so the others always show their first one */
    workspaces_only_on_primary(): boolean;
    /** The workspace that the user is on */
    active_workspace(): object;
    /** Reports something that shouldn't have happened */
    warn(message: string): void;
}

/** The widget that draws the tab bar of a tabbed leaf */
export interface TabBar {
    /** Shows the tab of this window as the active one */
    activate(window: WindowId): void;
    destroy(): void;
}

export class Forest<S extends TabBar = TabBar> {
    /** Gives leaves tabs and takes them away, and moves windows into and out of stacks */
    readonly tabs: Tabs<S>;

    /** The trees as a whole: starting, fitting and moving them, and where a new window goes */
    readonly trees: Trees<S>;

    constructor(private readonly env: TreeEnv) {
        this.tabs = new Tabs(this, env);
        this.trees = new Trees(this, env);
    }

    /** Stores window positions that have been requested. */
    requested: Map<WindowId, Request> = new Map();

    /** Stores stacks which must have their containers redrawn */
    stack_updates: Array<[Node.NodeStack, Fork.Fork]> = [];

    /** Every fork of every tree */
    forks: Set<Fork.Fork> = new Set();

    /** The top fork of every tree, so that finding a tree doesn't walk all of their forks */
    private readonly tops: Set<Fork.Fork> = new Set();

    /** The tab bars of the leaves that have tabs, by NodeStack.idx */
    stacks: arena.Arena<S> = new Arena();

    /**
     * The leaf of every tiled window. The forks keep it up to date as they take and drop branches, as
     * do the stack functions of `node` as windows join and leave leaves, so it can't disagree with the
     * tree.
     */
    readonly leaves: Map<WindowId, Node.NodeStack> = new Map();

    /** The fork that holds this fork, if any */
    parent_of(child: Fork.Fork): Fork.Fork | null {
        return child.parent;
    }

    /** The fork that holds the leaf of this window, if it's tiled */
    fork_of(window: WindowId): Fork.Fork | null {
        return this.leaves.get(window)?.parent ?? null;
    }

    /** Whether the window is tiled */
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

    /** The fork, the tabbed leaf that holds a window, and whether it's the fork's left branch */
    stack_of(window: WindowId): [Fork.Fork, Node.Node<Node.NodeStack>, boolean] | null {
        const fork = this.fork_of(window);
        if (!fork) return null;

        if (fork.left.is_in_stack(window)) return [fork, fork.left, true];
        if (fork.right?.is_in_stack(window)) return [fork, fork.right, false];
        return null;
    }

    /** The index of the tab bar of the stack that a window is in, if it's in one */
    stack_id(window: WindowId): number | null {
        return this.stack_of(window)?.[1].inner.idx ?? null;
    }

    /** The tab bar of the stack that a window is in, if it's in one */
    bar_of(window: WindowId): S | null {
        const id = this.stack_id(window);
        return id === null ? null : this.stacks.get(id);
    }

    /**
     * Swaps two tiled windows in the tree. A window in a stack stands for the stack's active window.
     * Returns the windows that swapped, and the forks to lay out again.
     */
    swap_windows(a: WindowId, b: WindowId): { windows: [WindowId, WindowId]; forks: [Fork.Fork, Fork.Fork] } | null {
        const a_fork = this.fork_of(a);
        const b_fork = this.fork_of(b);
        if (!a_fork || !b_fork) return null;

        const shown = (window: WindowId) => {
            const leaf = this.leaves.get(window);
            return leaf?.tabbed ? leaf.active : window;
        };
        a = shown(a);
        b = shown(b);

        const a_fn = a_fork.replace_window(this.env.tabs, a, b);
        const b_fn = b_fork.replace_window(this.env.tabs, b, a);
        if (a_fn) a_fn();
        if (b_fn) b_fn();

        return { windows: [a, b], forks: [a_fork, b_fork] };
    }

    /**
     * Turns the fork that holds a window the other way, and the forks below it whichever way suits
     * their areas, and works out where their windows go
     */
    toggle_orientation(layout: Node.Layout, window: WindowId, maximized: boolean): Result<void, string> {
        if (maximized) return Err('cannot toggle maximized window');

        const fork = this.fork_of(window);
        if (!fork) return Err('window is not attached to the tree');
        if (!fork.right) return Ok(void 0);

        fork.toggle_orientation();
        fork.measure(layout, fork.area);

        for (const child of this.iter(fork)) {
            if (child.inner.kind !== Node.NodeKind.FORK) continue;

            const child_fork = child.inner.fork;
            if (!child_fork.detached) {
                child_fork.rebalance_orientation();
                child_fork.measure(layout, child_fork.area);
            } else {
                this.env.warn(
                    `toggle_orientation: Fork(${child_fork.id}) does not exist to have its orientation toggled`,
                );
            }
        }

        return Ok(void 0);
    }

    /**
     * Untiles every window, as auto-tiling stops, and forgets the tab bars, which it returns for the
     * caller to destroy, so that their windows no longer find themselves in a stack first
     */
    release_all(): Array<S> {
        for (const tree of this.tops) {
            for (const branch of this.iter(tree)) {
                if (!branch.is_leaf()) continue;
                for (const window of branch.inner.entities) this.on_detach(window);
            }
        }

        const bars = Array.from(this.stacks.values());
        this.stacks.truncate(0);
        return bars;
    }

    /** Every tiled window, with the fork that holds its leaf */
    *tiled(): Generator<[WindowId, Fork.Fork], void> {
        for (const fork of this.forks) {
            for (const branch of [fork.left, fork.right]) {
                if (branch?.is_leaf()) {
                    for (const window of branch.inner.entities) yield [window, fork];
                }
            }
        }
    }

    /** The Stack that draws a leaf, which only one with tabs has */
    view_of(leaf: Node.NodeStack): S | null {
        return leaf.idx === null ? null : this.stacks.get(leaf.idx);
    }

    /**
     * The callback to execute when a window starts being tiled. It isn't called when a tiled window
     * only moves to another place in the tree.
     */
    on_attach: (window: WindowId) => void = () => {};

    /** Likewise for detachments */
    on_detach: (child: WindowId) => void = () => {};

    attach_fork(fork: Fork.Fork, window: WindowId, is_left: boolean) {
        const node = Node.Node.window(window);

        if (is_left) {
            if (fork.right) {
                fork.right = Node.Node.fork(
                    this.create_fork(fork.left, fork.right, fork.area_of_right(this.env.sizes), fork.root),
                );
            } else {
                fork.right = fork.left;
            }

            fork.left = node;
        } else {
            if (fork.right) {
                fork.left = Node.Node.fork(
                    this.create_fork(fork.left, fork.right, fork.area_of_left(this.env.sizes), fork.root),
                );
            }

            fork.right = node;
        }

        this.on_attach(window);
    }

    attach_stack(
        stack: Node.NodeStack,
        fork: Fork.Fork,
        new_entity: WindowId,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        const container = this.view_of(stack);
        if (container) {
            if (this.env.has_window(new_entity)) {
                this.on_attach(new_entity);
                stack_insert(this.env.tabs, stack, new_entity, stack_from_left);

                if (this.env.has_focus(new_entity)) {
                    container.activate(new_entity);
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
     * Attaches a `new` window to the fork which `onto` is attached to, and gives a tree that now has
     * two windows its outer gaps back
     */
    attach_window(
        onto_entity: WindowId,
        new_entity: WindowId,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        const fork = this.attach_window_(onto_entity, new_entity, place_by, stack_from_left);
        if (fork?.right) this.trees.unsmart(fork);
        return fork;
    }

    private attach_window_(
        onto_entity: WindowId,
        new_entity: WindowId,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        /** Place a window in a fork based on where the window was originally located */
        function place_by_keyboard(fork: Fork.Fork, src: Rect, left: Rect, right: Rect) {
            const from: [number, number] = [src.x + src.width / 2, src.y + src.height / 2];

            const lside = geom.shortest_side(from, left);
            const rside = geom.shortest_side(from, right);

            if (lside < rside) fork.swap_branches();
        }

        /** By default, new attachments are positioned on the left of a branch */
        function place(place_by: MoveBy, fork: Fork.Fork, left: Rect, right: Rect) {
            if ('swap' in place_by) {
                const { orientation, swap } = place_by;
                fork.set_orientation(orientation);
                if (swap) fork.swap_branches();
            } else if ('src' in place_by) {
                place_by_keyboard(fork, place_by.src, left, right);
            }
        }

        /** Fetch two rectangles representing the inner left and right halves of a fork
         *
         * In the case of a vertical fork, the left and right halves are the top and bottom
         */
        function area_of_halves(fork: Fork.Fork): [Rect, Rect] {
            const { x, y, width, height } = fork.area;

            return fork.is_horizontal()
                ? [
                      { y, height, width: width / 2, x: x },
                      { y, height, width: width / 2, x: x + width / 2 },
                  ]
                : [
                      { x, width, height: height / 2, y: y },
                      { x, width, height: height / 2, y: y + height / 2 },
                  ];
        }

        /** Create a fork and place this new fork on the left branch */
        const fork_and_place_on_left = (fork: Fork.Fork): Fork.Fork | null => {
            const area = fork.area_of_left(this.env.sizes);

            const new_fork = this.create_fork(fork.left, right_node, area, fork.root);

            fork.left = Node.Node.fork(new_fork);

            const [left, right] = area_of_halves(new_fork);
            place(place_by, new_fork, left, right);

            this.on_attach(new_entity);
            return fork;
        };

        /** Create a new fork and place this new fork on the right branch */
        const fork_and_place_on_right = (fork: Fork.Fork, right_branch: Node.Node): Fork.Fork | null => {
            const area = fork.area_of_right(this.env.sizes);
            const new_fork = this.create_fork(right_branch, right_node, area, fork.root);

            fork.right = Node.Node.fork(new_fork);

            const [left, right] = area_of_halves(new_fork);
            place(place_by, new_fork, left, right);

            this.on_attach(new_entity);
            return fork;
        };

        const right_node = Node.Node.window(new_entity);

        const fork = this.fork_of(onto_entity);
        if (!fork) return null;

        if (fork.left.is_window(onto_entity)) {
            if (fork.right) {
                return fork_and_place_on_left(fork);
            } else {
                fork.right = right_node;
                fork.set_ratio(fork.length() / 2);

                if ('src' in place_by) {
                    const [left, right] = area_of_halves(fork);
                    place_by_keyboard(fork, place_by.src, left, right);
                }

                this.on_attach(new_entity);
                return fork;
            }
        } else if (fork.left.is_in_stack(onto_entity)) {
            const stack = fork.left.inner;
            return this.attach_stack(stack, fork, new_entity, stack_from_left);
        } else if (fork.right) {
            if (fork.right.is_window(onto_entity)) {
                return fork_and_place_on_right(fork, fork.right);
            } else if (fork.right.is_in_stack(onto_entity)) {
                const stack = fork.right.inner;
                return this.attach_stack(stack, fork, new_entity, stack_from_left);
            }
        }

        return null;
    }

    /** Assigns the callback to trigger when a window starts being tiled */
    connect_on_attach(callback: (window: WindowId) => void): this {
        this.on_attach = callback;
        return this;
    }

    connect_on_detach(callback: (child: WindowId) => void): this {
        this.on_detach = callback;
        return this;
    }

    /** Create a new fork */
    create_fork(left: Node.Node, right: Node.Node | null, area: Rect, root: Root): Fork.Fork {
        const orientation = area.width > area.height ? Orientation.HORIZONTAL : Orientation.VERTICAL;
        const fork = new Fork.Fork(left, right, area, root, this.leaves, orientation);
        this.forks.add(fork);
        return fork;
    }

    /** Create a new top level fork */
    create_toplevel(window: WindowId, area: Rect, id: MonitorWorkspaceID): Fork.Fork {
        const workspace = this.env.workspaces.at(id[1]) ?? this.env.active_workspace();
        const on_primary = this.env.primary_monitor() === id[0];
        const root = new Root(id[0], workspace, on_primary, this.env.workspaces);
        const fork = this.create_fork(Node.Node.window(window), null, area, root);
        fork.is_toplevel = true;
        this.tops.add(fork);

        return fork;
    }

    /** Removes a fork that has left the tree */
    delete_fork(fork: Fork.Fork) {
        this.forks.delete(fork);
        this.tops.delete(fork);
        fork.leave_tree();
    }

    /** Detaches an entity from the a fork, re-arranging the fork's tree as necessary */
    detach(fork: Fork.Fork, window: WindowId): Fork.Fork | null {
        if (fork.detached) return null;

        // The fork which has been modified, and requires rebalancing
        let reflow_fork: Fork.Fork | null = null,
            // Stack detachments, however, need not rebalance the fork
            stack_detach = false;

        const parent = this.parent_of(fork);
        const on_left = fork.left.has(window);
        const branch = on_left ? fork.left : fork.right?.has(window) ? fork.right : null;

        if (branch?.is_leaf() && branch.inner.entities.length > 1) {
            // The window only leaves its stack, which keeps its place in the tree
            reflow_fork = fork;
            stack_detach = true;
            stack_remove(this.env.tabs, branch.inner, window);
        } else if (branch?.is_leaf()) {
            // The leaf leaves the tree along with its last window, whether or not it has tabs
            if (branch.inner.idx !== null) this.stacks.remove(branch.inner.idx)?.destroy();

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

        this.on_detach(window);

        if (reflow_fork && !stack_detach) {
            reflow_fork.rebalance_orientation();
        }

        if (reflow_fork) this.trees.fill_lone(reflow_fork);

        return reflow_fork;
    }

    /** The top fork of every tree, which is the one fork that may have a single child */
    toplevels(): IterableIterator<Fork.Fork> {
        return this.tops.values();
    }

    /** Finds the top fork of the tree on a monitor and workspace */
    find_toplevel([src_mon, src_work]: MonitorWorkspaceID): Fork.Fork | null {
        for (const fork of this.toplevels()) {
            if (fork.monitor == src_mon && fork.root.is_on(src_work)) return fork;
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

    /** Records window movements which have been queued. */
    private record(entity: WindowId, parent: Fork.Fork, rect: Rect) {
        this.requested.set(entity, {
            parent: parent,
            rect: rect,
        });
    }

    /**
     * Reassigns the child of a fork to the parent
     */
    private reassign_child_to_parent(child: Fork.Fork, parent: Fork.Fork, branch: Node.Node): Fork.Fork | null {
        if (parent.detached) return null;

        if (parent.left.is_fork(child)) {
            parent.left = branch;
        } else {
            parent.right = branch;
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
     * Moves the children of a child fork up to its parent, which takes the child's place
     *
     * Each fork has a left and optional right child
     */
    private reassign_children_to_parent(p_fork: Fork.Fork, c_fork: Fork.Fork) {
        if (c_fork.detached) {
            this.env.warn(`Fork(${c_fork.id}) does not exist`);
            return;
        }

        p_fork.left = c_fork.left;
        p_fork.right = c_fork.right;

        this.delete_fork(c_fork);
    }
}
