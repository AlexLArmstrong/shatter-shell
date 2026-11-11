import type { Fork } from './fork.js';

import { copy_rect, type Rect } from './geom.js';

/**
 * A node is either a fork, or a stack of windows, which is every leaf of the tree. A window on its own
 * is a stack of one that has no tab bar.
 */
export enum NodeKind {
    FORK = 1,
    STACK = 3,
}

/** Fetch the string representation of this value */
function node_kind_as_string(kind: NodeKind): string {
    switch (kind) {
        case NodeKind.FORK:
            return 'NodeKind.FORK';
        case NodeKind.STACK:
            return 'NodeKind.STACK';
    }
}

/** Identifies this node as a fork, which it links to directly */
export interface NodeFork {
    kind: NodeKind.FORK;
    fork: Fork;
}

/**
 * A leaf of the tree, which holds windows and shows one of them at a time. This is everything there
 * is to know about it: a tabbed leaf also has a Stack in Forest.stacks, which only draws it.
 *
 * A leaf without tabs holds exactly one window, and is what used to be a window node.
 */
export interface NodeStack {
    kind: NodeKind.STACK;
    /** Whether the leaf has a tab bar, and so can hold more than one window */
    tabbed: boolean;
    /** The index of the Stack in Forest.stacks that draws this leaf, which only a tabbed one has */
    idx: number | null;
    /** The windows, in the order of their tabs */
    entities: Array<WindowId>;
    /** The window that is shown. It's always one of the entities while there are any. */
    active: WindowId;
    /** The window that was shown before, which is shown again when the active one leaves */
    prev_active: WindowId | null;
    rect: Rect | null;
    /** The fork that holds this leaf, which only that fork sets, or null while none does */
    parent: Fork | null;
}

/*
 * A stack's windows, their order, and which of them is active only change through the functions
 * below. Each one changes the tree, which is the only record of them, and then has the stack drawn
 * again before returning, so that what is drawn is never behind the tree.
 */

/** Draws the tab bars of leaves again from the tree */
export interface TabBars {
    update(leaf: NodeStack): void;
}

/** What laying out a tree needs from outside of it, and where its results go */
export interface Layout {
    /** Half of the gap between windows, in pixels */
    readonly gap_inner_half: number;

    /** The height that a tabbed leaf keeps for its tab bar, in pixels */
    tab_height(): number;

    /** Whether the user is moving or resizing a window right now, which keeps the forks' ratios */
    manually_moved(): boolean;

    /** Says where a window of the fork `parent` goes */
    place(window: WindowId, parent: Fork, rect: Rect): void;

    /** Says that the tab bar of a tabbed leaf of `parent` needs placing again */
    restack(leaf: NodeStack, parent: Fork): void;
}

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

export type NodeADT = NodeFork | NodeStack;

/** A tiling node may either refer to a window entity, or another fork entity */
export class Node<T extends NodeADT = NodeADT> {
    /** The actual data for this node */
    inner: T;

    constructor(inner: T) {
        this.inner = inner;
    }

    /** Create a fork variant of a `Node` */
    static fork(fork: Fork): Node<NodeFork> {
        return new Node({ kind: NodeKind.FORK, fork });
    }

    /** Creates a leaf of one window, without tabs */
    static window(entity: WindowId): Node<NodeStack> {
        return new Node({
            kind: NodeKind.STACK,
            tabbed: false,
            idx: null,
            entities: [entity],
            active: entity,
            prev_active: null,
            rect: null,
            parent: null,
        });
    }

    /** Generates a string representation of the this value. */
    display(): string {
        let fmt = `Node{\n    kind: ${node_kind_as_string(this.inner.kind)},\n`;
        switch (this.inner.kind) {
            case NodeKind.FORK:
                fmt += `    fork: (${this.inner.fork.id})\n  }`;
                break;
            case NodeKind.STACK:
                fmt += `    tabbed: ${this.inner.tabbed}, entities: ${this.inner.entities}\n  }`;
                break;
        }
        return fmt;
    }

    /** Whether this is a leaf, which every node but a fork is */
    is_leaf(): this is Node<NodeStack> {
        return this.inner.kind === NodeKind.STACK;
    }

    /** Whether this is a leaf that holds the window, with tabs or without */
    has(entity: WindowId): this is Node<NodeStack> {
        return this.is_leaf() && this.inner.entities.some(other => entity === other);
    }

    /** Whether this is a leaf with tabs that holds the window */
    is_in_stack(entity: WindowId): this is Node<NodeStack> {
        return this.has(entity) && this.inner.tabbed;
    }

    /** Asks if this fork is the fork we are looking for */
    is_fork(fork: Fork): boolean {
        return this.inner.kind === NodeKind.FORK && this.inner.fork === fork;
    }

    /** Whether this is a leaf without tabs, which holds only this window */
    is_window(entity: WindowId): this is Node<NodeStack> {
        return this.has(entity) && !this.inner.tabbed;
    }

    /** The window of a leaf without tabs, or null for any other node */
    lone_window(): WindowId | null {
        return this.is_leaf() && !this.inner.tabbed ? (this.inner.entities[0] ?? null) : null;
    }

    /** Calculates the future arrangement of windows in this node */
    measure(layout: Layout, parent: Fork, area: Rect) {
        switch (this.inner.kind) {
            case NodeKind.FORK:
                const fork = this.inner.fork;
                if (!fork.detached) {
                    fork.measure(layout, area);
                }

                break;
            case NodeKind.STACK:
                // Only a tabbed leaf leaves room for its tab bar
                this.inner.rect = copy_rect(area);
                if (this.inner.tabbed) {
                    const tab_height = layout.tab_height();
                    this.inner.rect.y += tab_height;
                    this.inner.rect.height -= tab_height;
                }

                for (const entity of this.inner.entities) {
                    layout.place(entity, parent, this.inner.tabbed ? this.inner.rect : copy_rect(this.inner.rect));
                }

                if (this.inner.tabbed) layout.restack(this.inner, parent);
        }
    }
}
