import type { LayoutSizes } from './layout_sizes.js';
import type { Layout, Node, Leaf } from './node.js';
import type { Root } from './root.js';

import { copy_rect, type Rect } from './geom.js';
import { workspaceID } from './ids.js';
import { stack_replace } from './leaf.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';

const XPOS = 'x' as const;
const YPOS = 'y' as const;
const WIDTH = 'width' as const;
const HEIGHT = 'height' as const;

/**
 * A tiling branch contains two children nodes, which may either be leaves or sub-branches.
 *
 * Only the top branch of a tree may have just one child, its left: a branch below it that is left with
 * one child is replaced by that child.
 */
let next_branch_id = 1;

export class Branch {
    private left_!: Node;
    private right_: Node | null = null;
    /**
     * The branch that holds this one, or null for the top branch of a tree and a branch that has been
     * dropped. Only the branch that takes or drops this one sets it.
     */
    parent: Branch | null = null;
    /**
     * The leaf of every tiled window, shared by all the branches of a forest. A branch records the windows
     * of each leaf it takes and forgets those of each leaf it drops, and the stack functions of
     * `node` record the windows that join or leave a leaf.
     */
    readonly leaves: Map<WindowId, Leaf>;
    area: Rect;
    /** A number that tells branches apart in logs */
    readonly id: number = next_branch_id++;
    /**
     * Whether the branch has left the tree. A node of the tree that still links to it is out of date,
     * so walks of the tree skip it.
     */
    detached: boolean = false;
    /** The tree's monitor and workspace, which all of its branches share */
    readonly root: Root;
    length_left: number;
    prev_length_left: number;
    prev_ratio: number = 0.5;
    minimum_ratio: number = 0.1;
    orientation;

    orientation_changed: boolean = false;
    is_toplevel: boolean = false;

    smart_gapped: boolean = false;

    /** Tracks toggle count so that we may swap sides when toggled twice */
    private n_toggled: number = 0;

    constructor(
        left: Node,
        right: Node | null,
        area: Rect,
        root: Root,
        leaves: Map<WindowId, Leaf>,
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

    /** The left side, which every branch has */
    get left(): Node {
        return this.left_;
    }

    set left(side: Node) {
        const old = this.left_ as Node | undefined;
        this.left_ = side;
        this.take(side);
        if (old) this.drop(old);
    }

    /** The right side, which only the top branch of a tree may lack */
    get right(): Node | null {
        return this.right_;
    }

    set right(side: Node | null) {
        const old = this.right_;
        this.right_ = side;
        if (side) this.take(side);
        if (old) this.drop(old);
    }

    /** Whether one of the sides is this branch or leaf */
    private holds(inner: Branch | Leaf): boolean {
        return [this.left_, this.right_].some(
            side => side && (side.inner.kind === node.NodeKind.BRANCH ? side.inner.branch : side.inner) === inner,
        );
    }

    /** Becomes the parent of a side it now holds */
    private take(side: Node) {
        const inner = side.inner;
        if (inner.kind === node.NodeKind.BRANCH) {
            inner.branch.parent = this;
        } else {
            inner.parent = this;
            for (const window of inner.entities) this.leaves.set(window, inner);
        }
    }

    /** Stops being the parent of a side that it no longer holds */
    private drop(side: Node) {
        const inner = side.inner;
        if (!this.holds(inner.kind === node.NodeKind.BRANCH ? inner.branch : inner)) this.release(side);
    }

    /** Stops being the parent of a side, if it still is */
    private release(side: Node) {
        const inner = side.inner;
        if (inner.kind === node.NodeKind.BRANCH) {
            if (inner.branch.parent === this) inner.branch.parent = null;
        } else if (inner.parent === this) {
            inner.parent = null;
            for (const window of inner.entities) {
                if (this.leaves.get(window) === inner) this.leaves.delete(window);
            }
        }
    }

    /** Leaves the tree, letting go of its sides, which a branch that took them keeps */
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

    /** The calculated left area of this branch */
    area_of_left(sizes: LayoutSizes): Rect {
        let { x, y, width, height } = this.area;
        if (this.is_horizontal()) {
            width = this.length_left - sizes.gap_inner_half;
        } else {
            height = this.length_left - sizes.gap_inner_half;
        }
        return { x, y, width, height };
    }

    /** The calculated right area of this branch */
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

    find_side(entity: WindowId): Node | null {
        const locate = (side: Node): Node | null => (side.has(entity) ? side : null);

        const node = locate(this.left);
        if (node) return node;

        return this.right ? locate(this.right) : null;
    }

    /** If this branch has a horizontal orientation */
    is_horizontal(): boolean {
        return this.orientation == Orientation.HORIZONTAL;
    }

    length(): number {
        return this.is_horizontal() ? this.area.width : this.area.height;
    }

    /** Replaces the association of a window in a branch with another */
    replace_window(a: WindowId, b: WindowId): (() => void) | null {
        const side = this.left.has(a) ? this.left : this.right?.has(a) ? this.right : null;
        if (!side?.is_leaf()) return null;

        const leaf = side.inner;
        return () => stack_replace(leaf, a, b);
    }

    /** Sets a new area for this branch */
    set_area(area: Rect): Rect {
        this.area = area;
        return this.area;
    }

    /** Sets the ratio of this branch
     *
     * Ensures that the ratio is never smaller or larger than the constraints.
     */
    set_ratio(left_length: number): Branch {
        const branch_len = this.is_horizontal() ? this.area.width : this.area.height;
        const clamped = Math.round(Math.max(256, Math.min(branch_len - 256, left_length)));
        this.prev_length_left = clamped;
        this.length_left = clamped;
        return this;
    }

    /** Calculates the future arrangement of windows in this branch */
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

    /** Swaps the left side with the right side, if there is a right side */
    swap_sides() {
        if (this.right) {
            const temp = this.left;
            this.left = this.right;
            this.right = temp;
        }
    }

    /** Toggles the orientation of this branch */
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
