/**
 * The windows of a leaf: which it holds, in what order, and which of them is shown.
 *
 * A stack's windows, their order, and which of them is active only change through the functions
 * below. Each one changes the tree, which is the only record of them, and then has the stack drawn
 * again before returning, so that what is drawn is never behind the tree.
 */

import type { NodeStack, TabBars } from './node.js';

/** Draws the stack again from the tree */
function sync_tabs(tabs: TabBars, node: NodeStack) {
    tabs.update(node);
}

/** Records in the forest that a window joined a leaf, once the leaf is in a tree */
function track(node: NodeStack, entity: WindowId) {
    node.parent?.leaves.set(entity, node);
}

/** Forgets in the forest that a window was in a leaf, once it no longer is */
function untrack(node: NodeStack, entity: WindowId) {
    const leaves = node.parent?.leaves;
    if (leaves?.get(entity) === node && stack_find(node, entity) === null) leaves.delete(entity);
}

export function stack_find(node: NodeStack, entity: WindowId) {
    const idx = node.entities.findIndex(other => entity === other);
    return idx === -1 ? null : idx;
}

/** Shows this window of the stack, and remembers the one that was shown before */
export function stack_activate(tabs: TabBars, node: NodeStack, entity: WindowId) {
    if (stack_find(node, entity) === null) return;

    if (node.active !== entity) {
        node.prev_active = node.active;
        node.active = entity;
    }

    sync_tabs(tabs, node);
}

/** Adds a window at either end of a stack, behind its active window */
export function stack_insert(tabs: TabBars, node: NodeStack, entity: WindowId, at_end: boolean) {
    if (at_end) {
        node.entities.push(entity);
    } else {
        node.entities.unshift(entity);
    }

    track(node, entity);
    sync_tabs(tabs, node);
}

/**
 * Removes a window from a stack, returning where it was. If it was the active one, the previously
 * active window takes over if it's still there, and otherwise the one that is now in its place.
 */
export function stack_remove(tabs: TabBars, node: NodeStack, entity: WindowId): number | null {
    const idx = stack_find(node, entity);
    if (idx === null) return null;

    node.entities.splice(idx, 1);
    untrack(node, entity);

    if (node.prev_active === entity) node.prev_active = null;

    if (node.active === entity) {
        const next = node.prev_active ?? node.entities[Math.min(idx, node.entities.length - 1)];
        if (next !== undefined) node.active = next;
        node.prev_active = null;
    }

    sync_tabs(tabs, node);
    return idx;
}

/**
 * Puts another window in the place of one in a stack, such as when swapping windows. It also takes
 * over whether that window was active, so that a swap never shows an inactive tab, not even between
 * replacing the two windows.
 */
export function stack_replace(tabs: TabBars, node: NodeStack, old: WindowId, entity: WindowId) {
    const idx = stack_find(node, old);
    if (idx === null) return;

    node.entities[idx] = entity;
    untrack(node, old);
    track(node, entity);
    if (node.active === old) node.active = entity;
    if (node.prev_active === old) node.prev_active = entity;

    sync_tabs(tabs, node);
}

function stack_swap(tabs: TabBars, node: NodeStack, from: number, to: number) {
    const a = node.entities[from];
    const b = node.entities[to];
    if (a === undefined || b === undefined) return;

    node.entities[from] = b;
    node.entities[to] = a;
    sync_tabs(tabs, node);
}

/** Move the window in a stack to the left, and detach if it it as the end. */
export function stack_move_left(tabs: TabBars, node: NodeStack, entity: WindowId): boolean {
    const idx = stack_find(node, entity);
    if (idx === null) return false;

    if (idx === 0) {
        stack_remove(tabs, node, entity);
        return false;
    }

    stack_swap(tabs, node, idx - 1, idx);
    return true;
}

/** Move the window in a stack to the right, and detach if it is at the end. */
export function stack_move_right(tabs: TabBars, node: NodeStack, entity: WindowId): boolean {
    const idx = stack_find(node, entity);
    if (idx === null) return false;

    if (idx === node.entities.length - 1) {
        stack_remove(tabs, node, entity);
        return false;
    }

    stack_swap(tabs, node, idx + 1, idx);
    return true;
}

/**
 * The window of the tab beside the active one in a stack, to the left or the right, or null at that
 * end of the stack
 */
export function tab_beside(node: NodeStack, to_right: boolean): WindowId | null {
    const idx = stack_find(node, node.active);
    if (idx === null) return null;

    return node.entities[to_right ? idx + 1 : idx - 1] ?? null;
}
