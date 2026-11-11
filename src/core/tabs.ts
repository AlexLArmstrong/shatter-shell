import type { Branch } from './branch.js';
import type { Forest, TreeEnv } from './forest.js';
import type { TabBar } from './node.js';

import { stack_move_left, stack_move_right, stack_remove } from './leaf.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';
import { Direction } from './placement.js';

/**
 * Giving the leaves of a forest tabs, which lets them hold more than one window, and taking them
 * away, and moving windows into and out of the stacks that they make
 */
export class Tabs {
    constructor(
        private readonly forest: Forest,
        private readonly env: TreeEnv,
    ) {}

    /** Gives a leaf tabs, along with the tab bar that draws them, so that it can hold more windows */
    add_tabs(leaf: node.Leaf, make_bar: (leaf: node.Leaf) => TabBar) {
        if (leaf.tabbed) return;

        leaf.tabbed = true;
        leaf.bar = make_bar(leaf);
    }

    /** Takes the tabs from a leaf of one window, which releases the window */
    remove_tabs(leaf: node.Leaf) {
        leaf.bar?.destroy();

        leaf.tabbed = false;
        leaf.bar = null;
    }

    /**
     * Toggles the tabs of the leaf of `branch` that holds `window`. A leaf of one window without tabs
     * gets them when `toggled`. A stack of only this window loses them, and a top branch that is left
     * with its one leaf gives it to its parent.
     */
    unstack(
        layout: node.Layout,
        branch: Branch,
        window: WindowId,
        toggled: boolean,
        make_bar: (leaf: node.Leaf) => TabBar,
    ) {
        if (toggled && branch.left.is_window(window)) {
            this.add_tabs(branch.left.inner, make_bar);
            branch.measure(layout, branch.area);
        } else if (branch.left.is_in_stack(window)) {
            // Only a stack of one window loses its tabs
            if (branch.left.inner.entities.length === 1) {
                this.remove_tabs(branch.left.inner);
                branch.measure(layout, branch.area);
                if (!branch.right) this.forest.reassign_to_parent(branch, branch.left);
            }
        } else if (toggled && branch.right && branch.right.is_window(window)) {
            this.add_tabs(branch.right.inner, make_bar);
            branch.measure(layout, branch.area);
        } else if (branch.right && branch.right.is_in_stack(window)) {
            if (branch.right.inner.entities.length === 1) {
                this.remove_tabs(branch.right.inner);
                branch.measure(layout, branch.area);
            }
        }
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(layout: node.Layout, window: WindowId, make_bar: (leaf: node.Leaf) => TabBar) {
        const branch = this.forest.branch_of(window);
        if (!branch) return;

        const leaf = branch.left.is_window(window)
            ? branch.left
            : branch.right?.is_window(window)
              ? branch.right
              : null;
        if (!leaf) return;

        this.add_tabs(leaf.inner, make_bar);
        branch.measure(layout, branch.area);
    }

    /**
     * Puts a window that left a stack beside it, on the side of `direction`, and turns them to line up
     * that way: into a new branch with the stack, or into the branch's empty side
     *
     * @param is_left Whether the stack is the branch's left side
     */
    put_beside_stack(branch: Branch, is_left: boolean, window: WindowId, direction: Direction) {
        const orientation =
            direction === Direction.Left || direction === Direction.Right
                ? Orientation.HORIZONTAL
                : Orientation.VERTICAL;
        const after = direction === Direction.Right || direction === Direction.Down;
        const leaf = node.Node.window(window);

        if (branch.right) {
            const stack = is_left ? branch.left : branch.right;
            const [left, right] = after ? [stack, leaf] : [leaf, stack];
            const split = this.forest.create_branch(left, right, branch.area, branch.root);
            if (is_left) {
                branch.left = node.Node.branch(split);
            } else {
                branch.right = node.Node.branch(split);
            }
            split.set_orientation(orientation);
        } else {
            if (after) {
                branch.right = leaf;
            } else {
                branch.right = branch.left;
                branch.left = leaf;
            }
            branch.set_orientation(orientation);
        }
    }

    /**
     * Moves a window of a stack in a direction. Left and right move its tab, and it leaves the stack
     * at its end, or always when `leave`. Up and down always leave. A window that leaves goes beside
     * the stack, as {@link put_beside_stack} puts it. Says whether it left.
     */
    move_in_stack(branch: Branch, is_left: boolean, window: WindowId, direction: Direction, leave: boolean): boolean {
        const side = is_left ? branch.left : branch.right;
        if (!side?.is_leaf()) return false;

        const leaf = side.inner;

        let left_stack: boolean;
        if (leave || direction === Direction.Up || direction === Direction.Down) {
            stack_remove(leaf, window);
            left_stack = true;
        } else if (direction === Direction.Left) {
            left_stack = !stack_move_left(leaf, window);
        } else {
            left_stack = !stack_move_right(leaf, window);
        }

        if (left_stack) this.put_beside_stack(branch, is_left, window, direction);
        return left_stack;
    }
}
