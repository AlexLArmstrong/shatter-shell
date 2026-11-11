import type { LayoutSizes } from './layout_sizes.js';
import type { Layout, Node, NodeStack, TabBars } from './node.js';

import { copy_rect, type Rect } from './geom.js';
import { workspaceID } from './ids.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';

const XPOS = 'x' as const;
const YPOS = 'y' as const;
const WIDTH = 'width' as const;
const HEIGHT = 'height' as const;

/** The workspaces as the display server has them now */
export interface WorkspaceList {
    /** The index that `workspace` has now, or -1 if it has been removed */
    index_of(workspace: object): number;

    /** The workspace that has this index now, if there is one */
    at(index: number): object | null;

    /** How many workspaces there are */
    count(): number;

    /** Adds a workspace after the last one */
    append(): void;
}

/**
 * What a tree knows about where it is: its monitor and its workspace. Every fork of the tree shares
 * this one object, so that moving the tree only changes it once, and its forks can't disagree.
 */
export class Root {
    monitor: MonitorID;

    /**
     * The workspace that the tree is on. This is the display server's own workspace rather than its
     * index, as the workspaces are renumbered whenever one before it is removed or they're
     * reordered, and the tree must stay where it is. It's only compared, never asked anything.
     */
    workspace: object;

    on_primary_display: boolean;

    constructor(
        monitor: MonitorID,
        workspace: object,
        on_primary_display: boolean,
        private readonly workspaces: WorkspaceList,
    ) {
        this.monitor = monitor;
        this.workspace = workspace;
        this.on_primary_display = on_primary_display;
    }

    /** The index of the tree's workspace now, or -1 if it has been removed */
    index(): number {
        return this.workspaces.index_of(this.workspace);
    }

    /** Whether the tree's workspace still exists, rather than having been removed */
    workspace_exists(): boolean {
        return this.index() !== -1;
    }

    /** Whether the tree is on this workspace, given by its index as it is now */
    is_on(workspace: WorkspaceID): boolean {
        return this.workspaces.at(workspace) === this.workspace;
    }

    /** Moves the tree to the workspace that has this index now, if there is one */
    move_to(workspace: WorkspaceID) {
        const found = this.workspaces.at(workspace);
        if (found) this.workspace = found;
    }
}

/**
 * A tiling fork contains two children nodes, which may either be leaves or sub-forks.
 *
 * Only the top fork of a tree may have just one child, its left: a fork below it that is left with
 * one child is replaced by that child.
 */
let next_fork_id = 1;

export class Fork {
    private left_!: Node;
    private right_: Node | null = null;
    /**
     * The fork that holds this one, or null for the top fork of a tree and a fork that has been
     * dropped. Only the fork that takes or drops this one sets it.
     */
    parent: Fork | null = null;
    /**
     * The leaf of every tiled window, shared by all the forks of a forest. A fork records the windows
     * of each leaf it takes and forgets those of each leaf it drops, and the stack functions of
     * `node` record the windows that join or leave a leaf.
     */
    readonly leaves: Map<WindowId, NodeStack>;
    area: Rect;
    /** A number that tells forks apart in logs */
    readonly id: number = next_fork_id++;
    /**
     * Whether the fork has left the tree. A node of the tree that still links to it is out of date,
     * so walks of the tree skip it.
     */
    detached: boolean = false;
    /** The tree's monitor and workspace, which all of its forks share */
    readonly root: Root;
    length_left: number;
    prev_length_left: number;
    prev_ratio: number = 0.5;
    minimum_ratio: number = 0.1;
    orientation;

    orientation_changed: boolean = false;
    is_toplevel: boolean = false;

    smart_gapped: boolean = false;

    /** Tracks toggle count so that we may swap branches when toggled twice */
    private n_toggled: number = 0;

    constructor(
        left: Node,
        right: Node | null,
        area: Rect,
        root: Root,
        leaves: Map<WindowId, NodeStack>,
        orientation = Orientation.HORIZONTAL,
    ) {
        this.area = area;
        this.leaves = leaves;
        this.left = left;
        this.right = right;
        this.root = root;
        this.length_left = orientation === Orientation.HORIZONTAL ? this.area.width / 2 : this.area.height / 2;
        this.prev_length_left = this.length_left;
        this.orientation = orientation;
    }

    /** The left branch, which every fork has */
    get left(): Node {
        return this.left_;
    }

    set left(branch: Node) {
        const old = this.left_ as Node | undefined;
        this.left_ = branch;
        this.take(branch);
        if (old) this.drop(old);
    }

    /** The right branch, which only the top fork of a tree may lack */
    get right(): Node | null {
        return this.right_;
    }

    set right(branch: Node | null) {
        const old = this.right_;
        this.right_ = branch;
        if (branch) this.take(branch);
        if (old) this.drop(old);
    }

    /** Whether one of the branches is this fork or leaf */
    private holds(inner: Fork | NodeStack): boolean {
        return [this.left_, this.right_].some(
            branch => branch && (branch.inner.kind === node.NodeKind.FORK ? branch.inner.fork : branch.inner) === inner,
        );
    }

    /** Becomes the parent of a branch it now holds */
    private take(branch: Node) {
        const inner = branch.inner;
        if (inner.kind === node.NodeKind.FORK) {
            inner.fork.parent = this;
        } else {
            inner.parent = this;
            for (const window of inner.entities) this.leaves.set(window, inner);
        }
    }

    /** Stops being the parent of a branch that it no longer holds */
    private drop(branch: Node) {
        const inner = branch.inner;
        if (!this.holds(inner.kind === node.NodeKind.FORK ? inner.fork : inner)) this.release(branch);
    }

    /** Stops being the parent of a branch, if it still is */
    private release(branch: Node) {
        const inner = branch.inner;
        if (inner.kind === node.NodeKind.FORK) {
            if (inner.fork.parent === this) inner.fork.parent = null;
        } else if (inner.parent === this) {
            inner.parent = null;
            for (const window of inner.entities) {
                if (this.leaves.get(window) === inner) this.leaves.delete(window);
            }
        }
    }

    /** Leaves the tree, letting go of its branches, which a fork that took them keeps */
    leave_tree() {
        this.detached = true;
        this.release(this.left_);
        if (this.right_) this.release(this.right_);
    }

    /** The index of the tree's workspace as it is now, or -1 if it has been removed */
    get workspace(): WorkspaceID {
        return workspaceID(this.root.index());
    }

    /** Moves the tree to the workspace that has this index now */
    set workspace(workspace: WorkspaceID) {
        this.root.move_to(workspace);
    }

    /** The tree's monitor */
    get monitor(): MonitorID {
        return this.root.monitor;
    }

    set monitor(monitor: MonitorID) {
        this.root.monitor = monitor;
    }

    /** Whether the tree is on the primary monitor */
    get on_primary_display(): boolean {
        return this.root.on_primary_display;
    }

    set on_primary_display(primary: boolean) {
        this.root.on_primary_display = primary;
    }

    /** The calculated left area of this fork */
    area_of_left(sizes: LayoutSizes): Rect {
        let { x, y, width, height } = this.area;
        if (this.is_horizontal()) {
            width = this.length_left - sizes.gap_inner_half;
        } else {
            height = this.length_left - sizes.gap_inner_half;
        }
        return { x, y, width, height };
    }

    /** The calculated right area of this fork */
    area_of_right(sizes: LayoutSizes): Rect {
        let { x, y, width, height } = this.area;
        if (this.is_horizontal()) {
            x = x + this.length_left + sizes.gap_inner_half;
            width = width - this.length_left - sizes.gap_inner_half;
        } else {
            y = y + this.length_left + sizes.gap_inner_half;
            height = height - this.length_left - sizes.gap_inner_half;
        }
        return { x, y, width, height };
    }

    depth(): number {
        return this.is_horizontal() ? this.area.height : this.area.width;
    }

    find_branch(entity: WindowId): Node | null {
        const locate = (branch: Node): Node | null => (branch.has(entity) ? branch : null);

        const node = locate(this.left);
        if (node) return node;

        return this.right ? locate(this.right) : null;
    }

    /** If this fork has a horizontal orientation */
    is_horizontal(): boolean {
        return this.orientation == Orientation.HORIZONTAL;
    }

    length(): number {
        return this.is_horizontal() ? this.area.width : this.area.height;
    }

    /** Replaces the association of a window in a fork with another */
    replace_window(tabs: TabBars, a: WindowId, b: WindowId): (() => void) | null {
        const branch = this.left.has(a) ? this.left : this.right?.has(a) ? this.right : null;
        if (!branch?.is_leaf()) return null;

        const leaf = branch.inner;
        return () => node.stack_replace(tabs, leaf, a, b);
    }

    /** Sets a new area for this fork */
    set_area(area: Rect): Rect {
        this.area = area;
        return this.area;
    }

    /** Sets the ratio of this fork
     *
     * Ensures that the ratio is never smaller or larger than the constraints.
     */
    set_ratio(left_length: number): Fork {
        const fork_len = this.is_horizontal() ? this.area.width : this.area.height;
        const clamped = Math.round(Math.max(256, Math.min(fork_len - 256, left_length)));
        this.prev_length_left = clamped;
        this.length_left = clamped;
        return this;
    }

    /** Calculates the future arrangement of windows in this fork */
    measure(layout: Layout, area: Rect) {
        let ratio = null;

        const manually_moved = layout.manually_moved();

        if (!this.is_toplevel) {
            if (this.orientation_changed) {
                this.orientation_changed = false;
                ratio = this.length_left / this.depth();
            } else {
                ratio = this.length_left / this.length();
            }

            this.area = this.set_area(copy_rect(area));
        } else if (this.orientation_changed) {
            this.orientation_changed = false;
            ratio = this.length_left / this.depth();
        }

        if (ratio != null) {
            this.length_left = Math.round(ratio * this.length());
            if (manually_moved) this.prev_ratio = ratio;
        } else if (manually_moved) {
            this.prev_ratio = this.length_left / this.length();
        }

        if (this.right) {
            const [l, p, startpos] = this.is_horizontal() ? [WIDTH, XPOS, this.area.x] : [HEIGHT, YPOS, this.area.y];

            const region = copy_rect(this.area);

            const half = this.area[l] / 2;

            let length;
            if (this.length_left > half - 32 && this.length_left < half + 32) {
                length = half;
            } else {
                const diff = (startpos + this.length_left) % 32;
                length = this.length_left - diff + (diff > 16 ? 32 : 0);
                if (length == 0) length = 32;
            }

            region[l] = length - layout.gap_inner_half;

            this.left.measure(layout, this, region);

            region[p] = region[p] + length + layout.gap_inner_half;
            region[l] = this.area[l] - length - layout.gap_inner_half;

            this.right.measure(layout, this, region);
        } else {
            this.left.measure(layout, this, this.area);
        }
    }

    rebalance_orientation() {
        this.set_orientation(this.area.height > this.area.width ? Orientation.VERTICAL : Orientation.HORIZONTAL);
    }

    set_orientation(o: Orientation) {
        if (o !== this.orientation) {
            this.orientation = o;
            this.orientation_changed = true;
        }
    }

    /** Swaps the left branch with the right branch, if there is a right branch */
    swap_branches() {
        if (this.right) {
            const temp = this.left;
            this.left = this.right;
            this.right = temp;
        }
    }

    /** Toggles the orientation of this fork */
    toggle_orientation() {
        this.orientation = this.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL;

        this.orientation_changed = true;
        if (this.n_toggled === 1) {
            if (this.right) {
                const tmp = this.right;
                this.right = this.left;
                this.left = tmp;
            }
            this.n_toggled = 0;
        } else {
            this.n_toggled += 1;
        }
    }
}
