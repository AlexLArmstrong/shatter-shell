import Mtk from 'gi://Mtk';

import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Fork } from './fork.js';

/**
 * A node is either a fork, or a stack of windows, which is every leaf of the tree. A window on its own
 * is a stack of one that has no tab bar.
 */
export enum NodeKind {
    FORK = 1,
    LEAF = 3,
}

/** A node that's a fork */
export interface NodeFork {
    kind: NodeKind.FORK;
    fork: Fork;
}

/** The widget that draws the tab bar of a tabbed leaf */
export interface TabBar {
    /** Shows the tab of this window as the active one */
    activate(window: WindowId): void;
    /** Draws the bar again from its leaf, and places it, as the leaf changed */
    update(): void;
    destroy(): void;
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
    place(window: WindowId, parent: Fork, rect: Mtk.Rectangle): void;

    /** Says that the tab bar of a tabbed leaf of `parent` needs placing again */
    restack(leaf: NodeLeaf, parent: Fork): void;
}

export class NodeLeaf {
    readonly kind: NodeKind.LEAF = NodeKind.LEAF;
    tabbed = false;
    bar: TabBar | null = null;
    rect: Mtk.Rectangle | null = null;
    parent: Fork | null = null;

    private readonly _windows: Array<ShatterWindow>;
    private _active: ShatterWindow;
    private _prev_active: ShatterWindow | null = null;

    constructor(window: ShatterWindow) {
        this._windows = [window];
        this._active = window;
    }

    get windows(): ReadonlyArray<ShatterWindow> {
        return this._windows;
    }

    get active(): ShatterWindow {
        return this._active;
    }

    get prev_active(): ShatterWindow | null {
        return this._prev_active;
    }

    find(window_id: WindowId): number | null {
        const idx = this._windows.findIndex(other => window_id === other.id);
        return idx === -1 ? null : idx;
    }

    activate(window_id: WindowId) {
        const idx = this.find(window_id);
        const window = idx === null ? undefined : this._windows[idx];
        if (!window) return;

        if (this._active !== window) {
            this._prev_active = this._active;
            this._active = window;
        }

        this.bar?.update();
    }

    insert(window: ShatterWindow, at_end: boolean) {
        if (at_end) {
            this._windows.push(window);
        } else {
            this._windows.unshift(window);
        }
        this.parent?.hold_window(this, window);

        this.bar?.update();
    }

    remove(window_id: WindowId): number | null {
        const idx = this.find(window_id);
        if (idx === null) return null;

        const [window] = this._windows.splice(idx, 1);
        if (!window) return null;
        this.parent?.let_go_window(this, window);

        if (this._prev_active === window) this._prev_active = null;

        if (this._active === window) {
            const next = this._prev_active ?? this._windows[Math.min(idx, this._windows.length - 1)];
            if (next) this._active = next;
            this._prev_active = null;
        }

        this.bar?.update();
        return idx;
    }

    replace(old: WindowId, window: ShatterWindow) {
        const idx = this.find(old);
        const previous = idx === null ? undefined : this._windows[idx];
        if (idx === null || !previous) return;

        this._windows[idx] = window;
        this.parent?.hold_window(this, window);
        if (this.find(old) === null) this.parent?.let_go_window(this, previous);
        if (this._active === previous) this._active = window;
        if (this._prev_active === previous) this._prev_active = window;

        this.bar?.update();
    }

    move_left(window_id: WindowId): boolean {
        const idx = this.find(window_id);
        if (idx === null) return false;

        if (idx === 0) {
            this.remove(window_id);
            return false;
        }

        this.swap(idx - 1, idx);
        return true;
    }

    move_right(window_id: WindowId): boolean {
        const idx = this.find(window_id);
        if (idx === null) return false;

        if (idx === this._windows.length - 1) {
            this.remove(window_id);
            return false;
        }

        this.swap(idx + 1, idx);
        return true;
    }

    tab_beside(to_right: boolean): ShatterWindow | null {
        const idx = this.find(this._active.id);
        if (idx === null) return null;

        return this._windows[to_right ? idx + 1 : idx - 1] ?? null;
    }

    private swap(from: number, to: number) {
        const a = this._windows[from];
        const b = this._windows[to];
        if (a === undefined || b === undefined) return;

        this._windows[from] = b;
        this._windows[to] = a;
        this.bar?.update();
    }
}

export type NodeADT = NodeFork | NodeLeaf;

/** A node of the tree: a fork, or a leaf */
export class Node<T extends NodeADT = NodeADT> {
    inner: T;

    constructor(inner: T) {
        this.inner = inner;
    }

    static fork(fork: Fork): Node<NodeFork> {
        return new Node({ kind: NodeKind.FORK, fork });
    }

    static window(window: ShatterWindow): Node<NodeLeaf> {
        return new Node(new NodeLeaf(window));
    }

    /** Whether this is a leaf, which every node but a fork is */
    is_leaf(): this is Node<NodeLeaf> {
        return this.inner.kind === NodeKind.LEAF;
    }

    /** Whether this is a leaf that holds the window, with tabs or without */
    has(window_id: WindowId): this is Node<NodeLeaf> {
        return this.is_leaf() && this.inner.windows.some(other => window_id === other.id);
    }

    /** Whether this is a leaf with tabs that holds the window */
    is_in_stack(window_id: WindowId): this is Node<NodeLeaf> {
        return this.has(window_id) && this.inner.tabbed;
    }

    is_fork(fork: Fork): boolean {
        return this.inner.kind === NodeKind.FORK && this.inner.fork === fork;
    }

    /** Whether this is a leaf without tabs, which holds only this window */
    is_window(window_id: WindowId): this is Node<NodeLeaf> {
        return this.has(window_id) && !this.inner.tabbed;
    }

    /** The window of a leaf without tabs, or null for any other node */
    lone_window(): ShatterWindow | null {
        return this.is_leaf() && !this.inner.tabbed ? (this.inner.windows[0] ?? null) : null;
    }

    measure(layout: Layout, parent: Fork, area: Mtk.Rectangle) {
        switch (this.inner.kind) {
            case NodeKind.FORK:
                const fork = this.inner.fork;
                if (!fork.detached) {
                    fork.measure(layout, area);
                }

                break;
            case NodeKind.LEAF:
                // Only a tabbed leaf leaves room for its tab bar
                this.inner.rect = area.copy();
                if (this.inner.tabbed) {
                    const tab_height = layout.tab_height();
                    this.inner.rect.y += tab_height;
                    this.inner.rect.height -= tab_height;
                }

                for (const window of this.inner.windows) {
                    layout.place(window.id, parent, this.inner.tabbed ? this.inner.rect : this.inner.rect.copy());
                }

                if (this.inner.tabbed) layout.restack(this.inner, parent);
        }
    }
}
