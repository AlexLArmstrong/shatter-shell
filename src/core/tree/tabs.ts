/**
 * Giving the leaves of a forest tabs, which lets them hold more than one window, and taking them
 * away, and moving windows into and out of the stacks that they make
 */

import type { Branch } from './branch.js';
import type { Forest } from './forest.js';
import type { TabBar } from './node.js';

import { stack_move_left, stack_move_right, stack_remove } from './leaf.js';
import * as node from './node.js';
import { Orientation } from './orientation.js';
import { Direction } from './placement.js';
import * as Trees from './trees.js';

/** Gives a leaf tabs, along with the tab bar that draws them, so that it can hold more windows */
export function add_tabs(leaf: node.Leaf, make_bar: (leaf: node.Leaf) => TabBar) {
    if (leaf.tabbed) return;

    leaf.tabbed = true;
    leaf.bar = make_bar(leaf);
}

/** Takes the tabs from a leaf of one window, which releases the window */
export function remove_tabs(leaf: node.Leaf) {
    leaf.bar?.destroy();

    leaf.tabbed = false;
    leaf.bar = null;
}

/**
 * Toggles the tabs of the leaf of `branch` that holds `window`. A leaf of one window without tabs
 * gets them when `toggled`. A stack of only this window loses them, and a top branch that is left
 * with its one leaf gives it to its parent. Returns the branch to lay out again, or null if nothing
 * changed.
 */
export function unstack(
    forest: Forest,
    branch: Branch,
    window: WindowId,
    toggled: boolean,
    make_bar: (leaf: node.Leaf) => TabBar,
): Branch | null {
    if (toggled && branch.left.is_window(window)) {
        add_tabs(branch.left.inner, make_bar);
    } else if (branch.left.is_in_stack(window)) {
        // Only a stack of one window loses its tabs
        if (branch.left.inner.entities.length !== 1) return null;

        remove_tabs(branch.left.inner);
        if (!branch.right) forest.reassign_to_parent(branch, branch.left);
    } else if (toggled && branch.right && branch.right.is_window(window)) {
        add_tabs(branch.right.inner, make_bar);
    } else if (branch.right && branch.right.is_in_stack(window)) {
        if (branch.right.inner.entities.length !== 1) return null;

        remove_tabs(branch.right.inner);
    } else {
        return null;
    }

    // The branch may have given its leaf to its parent
    return forest.branch_of(window);
}

/** Gives the leaf of a window tabs, if it has none yet, and returns the branch to lay out again */
export function create_stack(forest: Forest, window: WindowId, make_bar: (leaf: node.Leaf) => TabBar): Branch | null {
    const branch = forest.branch_of(window);
    if (!branch) return null;

    const leaf = branch.left.is_window(window) ? branch.left : branch.right?.is_window(window) ? branch.right : null;
    if (!leaf) return null;

    add_tabs(leaf.inner, make_bar);
    return branch;
}

/**
 * Puts a window that isn't tiled beside a stack, on the side of `direction`, and turns them to line
 * up that way: into a new branch with the stack, or into the branch's empty side. A window that is
 * tiled already is refused, since it would then be in two leaves. Says whether it was put there.
 *
 * @param is_left Whether the stack is the branch's left side
 */
export function put_beside_stack(
    forest: Forest,
    branch: Branch,
    is_left: boolean,
    window: WindowId,
    direction: Direction,
): boolean {
    if (forest.is_tiled(window)) {
        forest.env.warn(`window ${window} is tiled already, so it can't be put beside a stack`);
        return false;
    }

    const orientation =
        direction === Direction.Left || direction === Direction.Right ? Orientation.HORIZONTAL : Orientation.VERTICAL;
    const after = direction === Direction.Right || direction === Direction.Down;
    const leaf = node.Node.window(window);

    if (branch.right) {
        const stack = is_left ? branch.left : branch.right;
        const [left, right] = after ? [stack, leaf] : [leaf, stack];
        const split = forest.create_branch(left, right, branch.area, branch.root);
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

    return true;
}

/** What {@link move_beside_stack} changed */
export interface MovedBesideStack {
    /** The branch that the window left, if it's still in the tree */
    left: Branch | null;
    /** The branch of the stack that the window is beside now, or null if the stack had gone, which leaves the window untiled */
    beside: Branch | null;
}

/**
 * Moves a tiled window from its place to beside the stack of `target`, on the side of `direction`,
 * as dropping it on the stack's edge does. It leaves its place first, which may change the branch
 * that holds the stack, so the stack is found after that.
 */
export function move_beside_stack(
    forest: Forest,
    window: WindowId,
    target: WindowId,
    direction: Direction,
): MovedBesideStack {
    const from = forest.branch_of(window);
    const reflow = from ? Trees.detach(forest, from, window, false) : null;
    const left = reflow && !reflow.detached ? reflow : null;

    const found = window === target ? null : forest.stack_of(target);
    if (!found) return { left, beside: null };

    const [branch, , is_left] = found;
    Trees.unsmart(forest, branch);
    put_beside_stack(forest, branch, is_left, window, direction);
    return { left, beside: branch };
}

/**
 * Moves a window of a stack in a direction. Left and right move its tab, and it leaves the stack
 * at its end, or always when `leave`. Up and down always leave. A window that leaves goes beside
 * the stack, as {@link put_beside_stack} puts it. Says whether it left.
 */
export function move_in_stack(
    forest: Forest,
    branch: Branch,
    is_left: boolean,
    window: WindowId,
    direction: Direction,
    leave: boolean,
): boolean {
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

    if (left_stack) put_beside_stack(forest, branch, is_left, window, direction);
    return left_stack;
}
