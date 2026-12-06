/**
 * Giving the leaves of a forest tabs, which lets them hold more than one window, and taking them
 * away, and moving windows into and out of the stacks that they make
 */

import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Forest } from './forest.js';
import type { Fork } from './fork.js';
import type { TabBar } from './node.js';

import * as node from './node.js';
import { Orientation } from './orientation.js';
import { Direction } from './placement.js';
import * as Trees from './trees.js';

/** Gives a leaf tabs, along with the tab bar that draws them, so that it can hold more windows */
export function add_tabs(leaf: node.NodeLeaf, make_bar: (leaf: node.NodeLeaf) => TabBar) {
    if (leaf.tabbed) return;

    leaf.tabbed = true;
    leaf.bar = make_bar(leaf);
}

/** Takes the tabs from a leaf of one window, which releases the window */
export function remove_tabs(leaf: node.NodeLeaf) {
    leaf.bar?.destroy();

    leaf.tabbed = false;
    leaf.bar = null;
}

/**
 * Toggles the tabs of the leaf of `fork` that holds `window`. A leaf of one window without tabs
 * gets them when `toggled`. A stack of only this window loses them, and a top fork that is left
 * with its one leaf gives it to its parent. Returns the fork to lay out again, or null if nothing
 * changed.
 */
export function unstack(
    forest: Forest,
    fork: Fork,
    window: ShatterWindow,
    toggled: boolean,
    make_bar: (leaf: node.NodeLeaf) => TabBar,
): Fork | null {
    if (toggled && fork.left.is_window(window.id)) {
        add_tabs(fork.left.inner, make_bar);
    } else if (fork.left.is_in_stack(window.id)) {
        // Only a stack of one window loses its tabs
        if (fork.left.inner.windows.length !== 1) return null;

        remove_tabs(fork.left.inner);
        if (!fork.right) forest.reassign_to_parent(fork, fork.left);
    } else if (toggled && fork.right && fork.right.is_window(window.id)) {
        add_tabs(fork.right.inner, make_bar);
    } else if (fork.right && fork.right.is_in_stack(window.id)) {
        if (fork.right.inner.windows.length !== 1) return null;

        remove_tabs(fork.right.inner);
    } else {
        return null;
    }

    // The fork may have given its leaf to its parent
    return forest.fork_of(window);
}

/** Gives the leaf of a window tabs, if it has none yet, and returns the fork to lay out again */
export function create_stack(
    forest: Forest,
    window: ShatterWindow,
    make_bar: (leaf: node.NodeLeaf) => TabBar,
): Fork | null {
    const fork = forest.fork_of(window);
    if (!fork) return null;

    const leaf = fork.left.is_window(window.id) ? fork.left : fork.right?.is_window(window.id) ? fork.right : null;
    if (!leaf) return null;

    add_tabs(leaf.inner, make_bar);
    return fork;
}

/**
 * Puts a window that isn't tiled beside a stack, on the side of `direction`, and turns them to line
 * up that way: into a new fork with the stack, or into the fork's empty side. A window that is
 * tiled already is refused, since it would then be in two leaves. Says whether it was put there.
 *
 * @param is_left Whether the stack is the fork's left side
 */
export function put_beside_stack(
    forest: Forest,
    fork: Fork,
    is_left: boolean,
    window: ShatterWindow,
    direction: Direction,
): boolean {
    if (forest.is_tiled(window)) {
        forest.env.warn(`window ${window.id} is tiled already, so it can't be put beside a stack`);
        return false;
    }

    const orientation =
        direction === Direction.Left || direction === Direction.Right ? Orientation.HORIZONTAL : Orientation.VERTICAL;
    const after = direction === Direction.Right || direction === Direction.Down;
    const leaf = node.Node.window(window);

    if (fork.right) {
        const stack = is_left ? fork.left : fork.right;
        const [left, right] = after ? [stack, leaf] : [leaf, stack];
        const split = forest.create_fork(left, right, fork.area, fork.tree);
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

    return true;
}

/** What {@link move_beside_stack} changed */
export interface MovedBesideStack {
    /** The fork that the window left, if it's still in the tree */
    left: Fork | null;
    /** The fork of the stack that the window is beside now, or null if the stack had gone, which leaves the window untiled */
    beside: Fork | null;
}

/**
 * Moves a tiled window from its place to beside the stack of `target`, on the side of `direction`,
 * as dropping it on the stack's edge does. It leaves its place first, which may change the fork
 * that holds the stack, so the stack is found after that.
 */
export function move_beside_stack(
    forest: Forest,
    window: ShatterWindow,
    target: ShatterWindow,
    direction: Direction,
): MovedBesideStack {
    const from = forest.fork_of(window);
    const reflow = from ? Trees.detach(forest, from, window, false) : null;
    const left = reflow && !reflow.detached ? reflow : null;

    const found = window === target ? null : forest.stack_of(target);
    if (!found) return { left, beside: null };

    const [fork, , is_left] = found;
    Trees.unsmart(forest, fork);
    put_beside_stack(forest, fork, is_left, window, direction);
    return { left, beside: fork };
}

/**
 * Moves a window of a stack in a direction. Left and right move its tab, and it leaves the stack
 * at its end, or always when `leave`. Up and down always leave. A window that leaves goes beside
 * the stack, as {@link put_beside_stack} puts it. Says whether it left.
 */
export function move_in_stack(
    forest: Forest,
    fork: Fork,
    is_left: boolean,
    window: ShatterWindow,
    direction: Direction,
    leave: boolean,
): boolean {
    const side = is_left ? fork.left : fork.right;
    if (!side?.is_leaf()) return false;

    const leaf = side.inner;

    let left_stack: boolean;
    if (leave || direction === Direction.Up || direction === Direction.Down) {
        leaf.remove(window.id);
        left_stack = true;
    } else if (direction === Direction.Left) {
        left_stack = !leaf.move_left(window.id);
    } else {
        left_stack = !leaf.move_right(window.id);
    }

    if (left_stack) put_beside_stack(forest, fork, is_left, window, direction);
    return left_stack;
}
