import Mtk from 'gi://Mtk';

import type { LayoutSizes } from '../geometry/layout_sizes.js';
import type { Layout, Node, NodeLeaf } from './node.js';
import type { Tree } from './tree.js';

import { workspaceID } from '../common/ids.js';
import { stack_replace } from './leaf.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';

const XPOS = 'x' as const;
const YPOS = 'y' as const;
const WIDTH = 'width' as const;
const HEIGHT = 'height' as const;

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
     * of each leaf it takes and forgets those of each leaf it drops, and the functions of leaf.ts record
     * the windows that join or leave a leaf.
     */
    readonly leaves: Map<WindowId, NodeLeaf>;
    area: Mtk.Rectangle;
    /** A number that tells forks apart in logs */
    readonly id: number = next_fork_id++;
    /**
     * Whether the fork has left the tree. A node of the tree that still links to it is out of date,
     * so walks of the tree skip it.
     */
    detached: boolean = false;
    /** The tree's monitor and workspace, which all of its forks share */
    readonly tree: Tree;
    length_left: number;
    prev_length_left: number;
    prev_ratio: number = 0.5;
    minimum_ratio: number = 0.1;
    orientation;

    orientation_changed: boolean = false;
    is_root: boolean = false;

    smart_gapped: boolean = false;

    /** Tracks toggle count so that we may swap sides when toggled twice */
    private n_toggled: number = 0;

    constructor(
        left: Node,
        right: Node | null,
        area: Mtk.Rectangle,
        root: Tree,
        leaves: Map<WindowId, NodeLeaf>,
        orientation = Orientation.HORIZONTAL,
    ) {
        this.area = area;
        this.leaves = leaves;
        this.left = left;
        this.right = right;
        this.tree = root;
        this.length_left = orientation === Orientation.HORIZONTAL ? this.area.width / 2 : this.area.height / 2;
        this.prev_length_left = this.length_left;
        this.orientation = orientation;
    }

    /** The left side, which every fork has. A fork takes the node it's given, and drops the one before. */
    get left(): Node {
        return this.left_;
    }

    set left(side: Node) {
        const old = this.left_ as Node | undefined;
        this.left_ = side;
        this.take(side);
        if (old) this.drop(old);
    }

    /** The right side, which only the top fork of a tree may lack */
    get right(): Node | null {
        return this.right_;
    }

    set right(side: Node | null) {
        const old = this.right_;
        this.right_ = side;
        if (side) this.take(side);
        if (old) this.drop(old);
    }

    /** Whether one of the sides is this fork or leaf */
    private holds(inner: Fork | NodeLeaf): boolean {
        return [this.left_, this.right_].some(
            side => side && (side.inner.kind === node.NodeKind.FORK ? side.inner.fork : side.inner) === inner,
        );
    }

    /** Becomes the parent of a side it now holds */
    private take(side: Node) {
        const inner = side.inner;
        if (inner.kind === node.NodeKind.FORK) {
            inner.fork.parent = this;
        } else {
            inner.parent = this;
            for (const window of inner.entities) this.leaves.set(window, inner);
        }
    }

    /** Stops being the parent of a side that it no longer holds */
    private drop(side: Node) {
        const inner = side.inner;
        if (!this.holds(inner.kind === node.NodeKind.FORK ? inner.fork : inner)) this.release(side);
    }

    /** Stops being the parent of a side, if it still is */
    private release(side: Node) {
        const inner = side.inner;
        if (inner.kind === node.NodeKind.FORK) {
            if (inner.fork.parent === this) inner.fork.parent = null;
        } else if (inner.parent === this) {
            inner.parent = null;
            for (const window of inner.entities) {
                if (this.leaves.get(window) === inner) this.leaves.delete(window);
            }
        }
    }

    /** Leaves the tree, letting go of its sides, which a fork that took them keeps */
    leave() {
        this.detached = true;
        this.release(this.left_);
        if (this.right_) this.release(this.right_);
    }

    /** The index of the tree's workspace as it is now, or -1 if it has been removed */
    get workspace(): WorkspaceID {
        return workspaceID(this.tree.index());
    }

    /** Moves the tree to the workspace that has this index now */
    set workspace(workspace: WorkspaceID) {
        this.tree.move_to(workspace);
    }

    get monitor(): MonitorID {
        return this.tree.monitor;
    }

    set monitor(monitor: MonitorID) {
        this.tree.monitor = monitor;
    }

    get on_primary_display(): boolean {
        return this.tree.on_primary_display;
    }

    set on_primary_display(primary: boolean) {
        this.tree.on_primary_display = primary;
    }

    area_of_left(sizes: LayoutSizes): Mtk.Rectangle {
        let { x, y, width, height } = this.area;
        if (this.is_horizontal()) {
            width = this.length_left - sizes.gap_inner_half;
        } else {
            height = this.length_left - sizes.gap_inner_half;
        }
        return new Mtk.Rectangle({ x, y, width, height });
    }

    area_of_right(sizes: LayoutSizes): Mtk.Rectangle {
        let { x, y, width, height } = this.area;
        if (this.is_horizontal()) {
            x = x + this.length_left + sizes.gap_inner_half;
            width = width - this.length_left - sizes.gap_inner_half;
        } else {
            y = y + this.length_left + sizes.gap_inner_half;
            height = height - this.length_left - sizes.gap_inner_half;
        }
        return new Mtk.Rectangle({ x, y, width, height });
    }

    depth(): number {
        return this.is_horizontal() ? this.area.height : this.area.width;
    }

    find_branch(window_id: WindowId): Node | null {
        const locate = (side: Node): Node | null => (side.has(window_id) ? side : null);

        const node = locate(this.left);
        if (node) return node;

        return this.right ? locate(this.right) : null;
    }

    is_horizontal(): boolean {
        return this.orientation == Orientation.HORIZONTAL;
    }

    length(): number {
        return this.is_horizontal() ? this.area.width : this.area.height;
    }

    /** Puts window `b` where `a` is in a leaf of this fork, once the returned function is called */
    replace_window(a: WindowId, b: WindowId): (() => void) | null {
        const side = this.left.has(a) ? this.left : this.right?.has(a) ? this.right : null;
        if (!side?.is_leaf()) return null;

        const leaf = side.inner;
        return () => stack_replace(leaf, a, b);
    }

    set_area(area: Mtk.Rectangle): Mtk.Rectangle {
        this.area = area;
        return this.area;
    }

    /** Sets the length of the left side, leaving at least 256 pixels on either side */
    set_ratio(left_length: number): Fork {
        const fork_len = this.is_horizontal() ? this.area.width : this.area.height;
        const clamped = Math.round(Math.max(256, Math.min(fork_len - 256, left_length)));
        this.prev_length_left = clamped;
        this.length_left = clamped;
        return this;
    }

    /** Works out where the windows of this fork go, in `area` */
    measure(layout: Layout, area: Mtk.Rectangle) {
        let ratio = null;

        const manually_moved = layout.manually_moved();

        if (!this.is_root) {
            if (this.orientation_changed) {
                this.orientation_changed = false;
                ratio = this.length_left / this.depth();
            } else {
                ratio = this.length_left / this.length();
            }

            this.area = this.set_area(area.copy());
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

            const region = this.area.copy();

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

    swap_branches() {
        if (this.right) {
            const temp = this.left;
            this.left = this.right;
            this.right = temp;
        }
    }

    /** Turns the fork the other way, and swaps its sides every second time */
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
