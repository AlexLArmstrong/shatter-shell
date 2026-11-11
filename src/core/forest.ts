import type { Rect } from './geom.js';
import type { LayoutSizes } from './layout_sizes.js';

import * as Branch from './branch.js';
import { stack_insert, stack_remove } from './leaf.js';
import * as Node from './node.js';
import { Orientation } from './orientation.js';
import { place, place_by_keyboard } from './placement.js';
import { Root, type WorkspaceList } from './root.js';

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
    parent: Branch.Branch;
    rect: Rect;
}

/** A collection of branches separated into trees
 *
 * Each display on each workspace has their own unique tree. A tree is a
 * collection of starting from an uppermost branch, and branching into
 * deeply-nested sub-branches.
 *
 * Each branch represents two nodes and an orientation, whereby a node may either
 * be a window or another branch. As windows are attached to other windows,
 * branches will be dynamically removed and created to accomodate the new
 * arrangement.
 */
/** What a forest needs from outside of it */
export interface TreeEnv {
    readonly workspaces: WorkspaceList;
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

export class Forest {
    /** What the trees need from the display server, which the operations on them also use */
    constructor(readonly env: TreeEnv) {}

    /** Stores window positions that have been requested. */
    requested: Map<WindowId, Request> = new Map();

    /** Stores stacks which must have their containers redrawn */
    stack_updates: Array<[Node.Leaf, Branch.Branch]> = [];

    /** Every branch of every tree */
    branches: Set<Branch.Branch> = new Set();

    /** The top branch of every tree, so that finding a tree doesn't walk all of their branches */
    private readonly tops: Set<Branch.Branch> = new Set();

    /**
     * The leaf of every tiled window. The branches keep it up to date as they take and drop sides, as
     * do the stack functions of `node` as windows join and leave leaves, so it can't disagree with the
     * tree.
     */
    readonly leaves: Map<WindowId, Node.Leaf> = new Map();

    /** The branch that holds this branch, if any */
    parent_of(child: Branch.Branch): Branch.Branch | null {
        return child.parent;
    }

    /** The branch that holds the leaf of this window, if it's tiled */
    branch_of(window: WindowId): Branch.Branch | null {
        return this.leaves.get(window)?.parent ?? null;
    }

    /** Whether the window is tiled */
    is_tiled(window: WindowId): boolean {
        return this.branch_of(window) !== null;
    }

    /** The branch that holds both windows' leaves, if one does */
    siblings(a: WindowId, b: WindowId): Branch.Branch | null {
        const branch = this.branch_of(a);
        return branch !== null && branch === this.branch_of(b) ? branch : null;
    }

    /**
     * The window that shares a branch with `window` when both are leaves of one window without tabs, as
     * a window dropped on the other swaps with it
     */
    sibling_of(window: WindowId): WindowId | null {
        const branch = this.branch_of(window);
        if (!branch?.right) return null;

        const left = branch.left.lone_window();
        const right = branch.right.lone_window();
        if (left === null || right === null) return null;

        return left === window ? right : right === window ? left : null;
    }

    /** The branch, the tabbed leaf that holds a window, and whether it's the branch's left side */
    stack_of(window: WindowId): [Branch.Branch, Node.Node<Node.Leaf>, boolean] | null {
        const branch = this.branch_of(window);
        if (!branch) return null;

        if (branch.left.is_in_stack(window)) return [branch, branch.left, true];
        if (branch.right?.is_in_stack(window)) return [branch, branch.right, false];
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

    /** Every tiled window, with the branch that holds its leaf */
    *tiled(): Generator<[WindowId, Branch.Branch], void> {
        for (const branch of this.branches) {
            for (const side of [branch.left, branch.right]) {
                if (side?.is_leaf()) {
                    for (const window of side.inner.entities) yield [window, branch];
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

    attach_branch(branch: Branch.Branch, window: WindowId, is_left: boolean) {
        const node = Node.Node.window(window);

        if (is_left) {
            if (branch.right) {
                branch.right = Node.Node.branch(
                    this.create_branch(branch.left, branch.right, branch.area_of_right(this.env.sizes), branch.root),
                );
            } else {
                branch.right = branch.left;
            }

            branch.left = node;
        } else {
            if (branch.right) {
                branch.left = Node.Node.branch(
                    this.create_branch(branch.left, branch.right, branch.area_of_left(this.env.sizes), branch.root),
                );
            }

            branch.right = node;
        }

        this.on_attach(window);
    }

    attach_stack(
        stack: Node.Leaf,
        branch: Branch.Branch,
        new_entity: WindowId,
        stack_from_left: boolean,
    ): Branch.Branch | null {
        const container = stack.bar;
        if (container) {
            if (this.env.has_window(new_entity)) {
                this.on_attach(new_entity);
                stack_insert(stack, new_entity, stack_from_left);

                if (this.env.has_focus(new_entity)) {
                    container.activate(new_entity);
                }

                return branch;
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
     * it, in a new branch of the two that takes its side, which `place_by` turns and orders. Beside the
     * lone window of a tree, the new one takes the empty side of the top branch instead.
     */
    attach_window(
        onto_entity: WindowId,
        new_entity: WindowId,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Branch.Branch | null {
        const branch = this.branch_of(onto_entity);
        if (!branch) return null;

        const on_left = branch.left.has(onto_entity);
        const side = on_left ? branch.left : branch.right;
        if (!side?.is_leaf()) return null;

        if (side.inner.tabbed) return this.attach_stack(side.inner, branch, new_entity, stack_from_left);

        const leaf = Node.Node.window(new_entity);
        if (on_left && !branch.right) {
            branch.right = leaf;
            branch.set_ratio(branch.length() / 2);
            if ('src' in place_by) place_by_keyboard(branch, place_by.src);
        } else {
            const area = on_left ? branch.area_of_left(this.env.sizes) : branch.area_of_right(this.env.sizes);
            const split = this.create_branch(side, leaf, area, branch.root);
            if (on_left) {
                branch.left = Node.Node.branch(split);
            } else {
                branch.right = Node.Node.branch(split);
            }
            place(split, place_by);
        }

        this.on_attach(new_entity);
        return branch;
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

    /** Create a new branch */
    create_branch(left: Node.Node, right: Node.Node | null, area: Rect, root: Root): Branch.Branch {
        const orientation = area.width > area.height ? Orientation.HORIZONTAL : Orientation.VERTICAL;
        const branch = new Branch.Branch(left, right, area, root, this.leaves, orientation);
        this.branches.add(branch);
        return branch;
    }

    /** Create a new top level branch */
    create_toplevel(window: WindowId, area: Rect, id: MonitorWorkspaceID): Branch.Branch {
        const workspace = this.env.workspaces.at(id[1]) ?? this.env.active_workspace();
        const on_primary = this.env.primary_monitor() === id[0];
        const root = new Root(id[0], workspace, on_primary, this.env.workspaces);
        const branch = this.create_branch(Node.Node.window(window), null, area, root);
        branch.is_toplevel = true;
        this.tops.add(branch);

        return branch;
    }

    /** Removes a branch that has left the tree */
    delete_branch(branch: Branch.Branch) {
        this.branches.delete(branch);
        this.tops.delete(branch);
        branch.leave_tree();
    }

    /** Detaches an entity from the a branch, re-arranging the branch's tree as necessary */
    detach(branch: Branch.Branch, window: WindowId): Branch.Branch | null {
        if (branch.detached) return null;

        // The branch which has been modified, and requires rebalancing
        let reflow_branch: Branch.Branch | null = null,
            // A window that only leaves a stack needs no rebalance of the branch
            stack_detach = false;

        const parent = this.parent_of(branch);
        const on_left = branch.left.has(window);
        const side = on_left ? branch.left : branch.right?.has(window) ? branch.right : null;

        if (side?.is_leaf() && side.inner.entities.length > 1) {
            // The window only leaves its stack, which keeps its place in the tree
            reflow_branch = branch;
            stack_detach = true;
            stack_remove(side.inner, window);
        } else if (side?.is_leaf()) {
            // The leaf leaves the tree along with its last window, whether or not it has tabs
            side.inner.bar?.destroy();
            side.inner.bar = null;

            if (on_left) {
                if (parent && branch.right) {
                    reflow_branch = this.reassign_child_to_parent(branch, parent, branch.right);
                } else if (branch.right) {
                    reflow_branch = branch;
                    switch (branch.right.inner.kind) {
                        case Node.NodeKind.BRANCH:
                            this.reassign_children_to_parent(branch, branch.right.inner.branch);
                            break;
                        default:
                            const detached = branch.right;
                            branch.left = detached;
                            branch.right = null;
                    }
                } else {
                    this.delete_branch(branch);
                }
            } else if (parent) {
                reflow_branch = this.reassign_child_to_parent(branch, parent, branch.left);
            } else {
                reflow_branch = branch;

                switch (branch.left.inner.kind) {
                    case Node.NodeKind.BRANCH:
                        this.reassign_children_to_parent(branch, branch.left.inner.branch);
                        break;
                    default:
                        branch.right = null;
                        break;
                }
            }
        }

        this.on_detach(window);

        if (reflow_branch && !stack_detach) {
            reflow_branch.rebalance_orientation();
        }

        return reflow_branch;
    }

    /** The top branch of every tree, which is the one branch that may have a single child */
    toplevels(): IterableIterator<Branch.Branch> {
        return this.tops.values();
    }

    /** Finds the top branch of the tree on a monitor and workspace */
    find_toplevel([src_mon, src_work]: MonitorWorkspaceID): Branch.Branch | null {
        for (const branch of this.toplevels()) {
            if (branch.monitor == src_mon && branch.root.is_on(src_work)) return branch;
        }

        return null;
    }

    /** Walks the tree starting at a given branch. */
    *iter(start: Branch.Branch) {
        let branch: Branch.Branch | undefined = start.detached ? undefined : start;
        const branches = Array.from<Branch.Branch>({ length: 2 });

        while (branch) {
            {
                if (branch.left.inner.kind === Node.NodeKind.BRANCH) {
                    const child = branch.left.inner.branch;
                    if (!child.detached) branches.push(child);
                }
                yield branch.left;
            }

            if (branch.right) {
                if (branch.right.inner.kind === Node.NodeKind.BRANCH) {
                    const child = branch.right.inner.branch;
                    if (!child.detached) branches.push(child);
                }
                yield branch.right;
            }

            branch = branches.pop()!;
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
    private record(entity: WindowId, parent: Branch.Branch, rect: Rect) {
        this.requested.set(entity, {
            parent: parent,
            rect: rect,
        });
    }

    /**
     * Reassigns the child of a branch to the parent
     */
    private reassign_child_to_parent(
        child: Branch.Branch,
        parent: Branch.Branch,
        side: Node.Node,
    ): Branch.Branch | null {
        if (parent.detached) return null;

        if (parent.left.is_branch(child)) {
            parent.left = side;
        } else {
            parent.right = side;
        }

        this.delete_branch(child);

        return parent;
    }

    reassign_to_parent(child: Branch.Branch, reassign: Node.Node) {
        const p_branch = this.parent_of(child);
        if (p_branch) {
            if (p_branch.left.is_branch(child)) {
                p_branch.left = reassign;
            } else {
                p_branch.right = reassign;
            }

            this.delete_branch(child);
        }
    }

    /**
     * Moves the children of a child branch up to its parent, which takes the child's place
     *
     * Each branch has a left and optional right child
     */
    private reassign_children_to_parent(p_branch: Branch.Branch, c_branch: Branch.Branch) {
        if (c_branch.detached) {
            this.env.warn(`Branch(${c_branch.id}) does not exist`);
            return;
        }

        p_branch.left = c_branch.left;
        p_branch.right = c_branch.right;

        this.delete_branch(c_branch);
    }
}
