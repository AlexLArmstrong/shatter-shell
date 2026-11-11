import type { Forest, TabBar, TreeEnv } from './forest.js';
import type { Fork } from './fork.js';

import { stack_move_left, stack_move_right, stack_remove } from './leaf.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';
import { Direction } from './placement.js';

/**
 * Giving the leaves of a forest tabs, which lets them hold more than one window, and taking them
 * away, and moving windows into and out of the stacks that they make
 */
export class Tabs<S extends TabBar = TabBar> {
    constructor(
        private readonly forest: Forest<S>,
        private readonly env: TreeEnv,
    ) {}

    /** Gives a leaf tabs, along with the tab bar that draws them, so that it can hold more windows */
    add_tabs(leaf: node.NodeStack, make_bar: (leaf: node.NodeStack) => S) {
        if (leaf.tabbed) return;

        leaf.tabbed = true;
        leaf.idx = this.forest.stacks.insert(make_bar(leaf));
    }

    /** Takes the tabs from a leaf of one window, which releases the window */
    remove_tabs(leaf: node.NodeStack) {
        if (leaf.idx !== null) this.forest.stacks.remove(leaf.idx)?.destroy();

        leaf.tabbed = false;
        leaf.idx = null;
    }

    /**
     * Toggles the tabs of the leaf of `fork` that holds `window`. A leaf of one window without tabs
     * gets them when `toggled`. A stack of only this window loses them, and a top fork that is left
     * with its one leaf gives it to its parent.
     */
    unstack(
        layout: node.Layout,
        fork: Fork,
        window: WindowId,
        toggled: boolean,
        make_bar: (leaf: node.NodeStack) => S,
    ) {
        if (toggled && fork.left.is_window(window)) {
            this.add_tabs(fork.left.inner, make_bar);
            fork.measure(layout, fork.area);
        } else if (fork.left.is_in_stack(window)) {
            // Only a stack of one window loses its tabs
            if (fork.left.inner.entities.length === 1) {
                this.remove_tabs(fork.left.inner);
                fork.measure(layout, fork.area);
                if (!fork.right) this.forest.reassign_to_parent(fork, fork.left);
            }
        } else if (toggled && fork.right && fork.right.is_window(window)) {
            this.add_tabs(fork.right.inner, make_bar);
            fork.measure(layout, fork.area);
        } else if (fork.right && fork.right.is_in_stack(window)) {
            if (fork.right.inner.entities.length === 1) {
                this.remove_tabs(fork.right.inner);
                fork.measure(layout, fork.area);
            }
        }
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(layout: node.Layout, window: WindowId, make_bar: (leaf: node.NodeStack) => S) {
        const fork = this.forest.fork_of(window);
        if (!fork) return;

        const leaf = fork.left.is_window(window) ? fork.left : fork.right?.is_window(window) ? fork.right : null;
        if (!leaf) return;

        this.add_tabs(leaf.inner, make_bar);
        fork.measure(layout, fork.area);
    }

    /**
     * Puts a window that left a stack beside it, on the side of `direction`, and turns them to line up
     * that way: into a new fork with the stack, or into the fork's empty side
     *
     * @param is_left Whether the stack is the fork's left branch
     */
    put_beside_stack(fork: Fork, is_left: boolean, window: WindowId, direction: Direction) {
        const orientation =
            direction === Direction.Left || direction === Direction.Right
                ? Orientation.HORIZONTAL
                : Orientation.VERTICAL;
        const after = direction === Direction.Right || direction === Direction.Down;
        const leaf = node.Node.window(window);

        if (fork.right) {
            const stack = is_left ? fork.left : fork.right;
            const [left, right] = after ? [stack, leaf] : [leaf, stack];
            const split = this.forest.create_fork(left, right, fork.area, fork.root);
            if (is_left) {
                fork.left = node.Node.fork(split);
            } else {
                fork.right = node.Node.fork(split);
            }
            split.set_orientation(orientation);
        } else {
            if (after) {
                fork.right = leaf;
            } else {
                fork.right = fork.left;
                fork.left = leaf;
            }
            fork.set_orientation(orientation);
        }
    }

    /**
     * Moves a window of a stack in a direction. Left and right move its tab, and it leaves the stack
     * at its end, or always when `leave`. Up and down always leave. A window that leaves goes beside
     * the stack, as {@link put_beside_stack} puts it. Says whether it left.
     */
    move_in_stack(fork: Fork, is_left: boolean, window: WindowId, direction: Direction, leave: boolean): boolean {
        const branch = is_left ? fork.left : fork.right;
        if (!branch?.is_leaf()) return false;

        const leaf = branch.inner;
        const tabs = this.env.tabs;

        let left_stack: boolean;
        if (leave || direction === Direction.Up || direction === Direction.Down) {
            stack_remove(tabs, leaf, window);
            left_stack = true;
        } else if (direction === Direction.Left) {
            left_stack = !stack_move_left(tabs, leaf, window);
        } else {
            left_stack = !stack_move_right(tabs, leaf, window);
        }

        if (left_stack) this.put_beside_stack(fork, is_left, window, direction);
        return left_stack;
    }
}
