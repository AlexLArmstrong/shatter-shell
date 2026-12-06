/**
 * The windows of a leaf: which it holds, in what order, and which of them is shown.
 *
 * A stack's windows, their order, and which of them is active only change through the functions
 * below. Each one changes the tree, which is the only record of them, and then has the stack drawn
 * again before returning, so that what is drawn is never behind the tree.
 */

import type { NodeLeaf } from './node.js';

/** Draws the stack again from the tree */
function sync_tabs(node: NodeLeaf) {
    node.bar?.update();
}

/** Records in the forest that a window joined a leaf, once the leaf is in a tree */
function track(node: NodeLeaf, window_id: WindowId) {
    node.parent?.leaves.set(window_id, node);
}

/** Forgets in the forest that a window was in a leaf, once it no longer is */
function untrack(node: NodeLeaf, window_id: WindowId) {
    const leaves = node.parent?.leaves;
    if (leaves?.get(window_id) === node && stack_find(node, window_id) === null) leaves.delete(window_id);
}

export function stack_find(node: NodeLeaf, window_id: WindowId) {
    const idx = node.entities.findIndex(other => window_id === other);
    return idx === -1 ? null : idx;
}

/** Shows this window of the stack, and remembers the one that was shown before */
export function stack_activate(node: NodeLeaf, window_id: WindowId) {
    if (stack_find(node, window_id) === null) return;

    if (node.active !== window_id) {
        node.prev_active = node.active;
        node.active = window_id;
    }

    sync_tabs(node);
}

/** Adds a window at either end of a stack, behind its active window */
export function stack_insert(node: NodeLeaf, window_id: WindowId, at_end: boolean) {
    if (at_end) {
        node.entities.push(window_id);
    } else {
        node.entities.unshift(window_id);
    }

    track(node, window_id);
    sync_tabs(node);
}

/**
 * Removes a window from a stack, returning where it was. If it was the active one, the previously
 * active window takes over if it's still there, and otherwise the one that is now in its place.
 */
export function stack_remove(node: NodeLeaf, window_id: WindowId): number | null {
    const idx = stack_find(node, window_id);
    if (idx === null) return null;

    node.entities.splice(idx, 1);
    untrack(node, window_id);

    if (node.prev_active === window_id) node.prev_active = null;

    if (node.active === window_id) {
        const next = node.prev_active ?? node.entities[Math.min(idx, node.entities.length - 1)];
        if (next !== undefined) node.active = next;
        node.prev_active = null;
    }

    sync_tabs(node);
    return idx;
}

/**
 * Puts another window in the place of one in a stack, such as when swapping windows. It also takes
 * over whether that window was active, so that a swap never shows an inactive tab, not even between
 * replacing the two windows.
 */
export function stack_replace(node: NodeLeaf, old: WindowId, window_id: WindowId) {
    const idx = stack_find(node, old);
    if (idx === null) return;

    node.entities[idx] = window_id;
    untrack(node, old);
    track(node, window_id);
    if (node.active === old) node.active = window_id;
    if (node.prev_active === old) node.prev_active = window_id;

    sync_tabs(node);
}

function stack_swap(node: NodeLeaf, from: number, to: number) {
    const a = node.entities[from];
    const b = node.entities[to];
    if (a === undefined || b === undefined) return;

    node.entities[from] = b;
    node.entities[to] = a;
    sync_tabs(node);
}

/** Moves a window's tab to the left, or out of the stack if it's the first, and says whether it stayed */
export function stack_move_left(node: NodeLeaf, window_id: WindowId): boolean {
    const idx = stack_find(node, window_id);
    if (idx === null) return false;

    if (idx === 0) {
        stack_remove(node, window_id);
        return false;
    }

    stack_swap(node, idx - 1, idx);
    return true;
}

/** Moves a window's tab to the right, or out of the stack if it's the last, and says whether it stayed */
export function stack_move_right(node: NodeLeaf, window_id: WindowId): boolean {
    const idx = stack_find(node, window_id);
    if (idx === null) return false;

    if (idx === node.entities.length - 1) {
        stack_remove(node, window_id);
        return false;
    }

    stack_swap(node, idx + 1, idx);
    return true;
}

/**
 * The window of the tab beside the active one in a stack, to the left or the right, or null at that
 * end of the stack
 */
export function tab_beside(node: NodeLeaf, to_right: boolean): WindowId | null {
    const idx = stack_find(node, node.active);
    if (idx === null) return null;

    return node.entities[to_right ? idx + 1 : idx - 1] ?? null;
}
