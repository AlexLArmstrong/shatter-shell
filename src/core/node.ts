import type { Branch } from './branch.js';

import { copy_rect, type Rect } from './geom.js';

/**
 * A node is either a branch, or a stack of windows, which is every leaf of the tree. A window on its own
 * is a stack of one that has no tab bar.
 */
export enum NodeKind {
    BRANCH = 1,
    LEAF = 3,
}

/** Fetch the string representation of this value */
function node_kind_as_string(kind: NodeKind): string {
    switch (kind) {
        case NodeKind.BRANCH:
            return 'NodeKind.BRANCH';
        case NodeKind.LEAF:
            return 'NodeKind.LEAF';
    }
}

/** Identifies this node as a branch, which it links to directly */
export interface NodeBranch {
    kind: NodeKind.BRANCH;
    branch: Branch;
}

/**
 * A leaf of the tree, which holds windows and shows one of them at a time. This is everything there
 * is to know about it: a tabbed leaf also has a tab bar, which only draws it.
 *
 * A leaf without tabs holds exactly one window, and is what used to be a window node.
 */
export interface Leaf {
    kind: NodeKind.LEAF;
    /** Whether the leaf has a tab bar, and so can hold more than one window */
    tabbed: boolean;
    /** The tab bar that draws this leaf, which only a tabbed one has */
    bar: TabBar | null;
    /** The windows, in the order of their tabs */
    entities: Array<WindowId>;
    /** The window that is shown. It's always one of the entities while there are any. */
    active: WindowId;
    /** The window that was shown before, which is shown again when the active one leaves */
    prev_active: WindowId | null;
    rect: Rect | null;
    /** The branch that holds this leaf, which only that branch sets, or null while none does */
    parent: Branch | null;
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

    /** Whether the user is moving or resizing a window right now, which keeps the branches' ratios */
    manually_moved(): boolean;

    /** Says where a window of the branch `parent` goes */
    place(window: WindowId, parent: Branch, rect: Rect): void;

    /** Says that the tab bar of a tabbed leaf of `parent` needs placing again */
    restack(leaf: Leaf, parent: Branch): void;
}

export type NodeADT = NodeBranch | Leaf;

/** A tiling node may either refer to a window entity, or another branch entity */
export class Node<T extends NodeADT = NodeADT> {
    /** The actual data for this node */
    inner: T;

    constructor(inner: T) {
        this.inner = inner;
    }

    /** Create a branch variant of a `Node` */
    static branch(branch: Branch): Node<NodeBranch> {
        return new Node({ kind: NodeKind.BRANCH, branch });
    }

    /** Creates a leaf of one window, without tabs */
    static window(entity: WindowId): Node<Leaf> {
        return new Node({
            kind: NodeKind.LEAF,
            tabbed: false,
            bar: null,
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
            case NodeKind.BRANCH:
                fmt += `    branch: (${this.inner.branch.id})\n  }`;
                break;
            case NodeKind.LEAF:
                fmt += `    tabbed: ${this.inner.tabbed}, entities: ${this.inner.entities}\n  }`;
                break;
        }
        return fmt;
    }

    /** Whether this is a leaf, which every node but a branch is */
    is_leaf(): this is Node<Leaf> {
        return this.inner.kind === NodeKind.LEAF;
    }

    /** Whether this is a leaf that holds the window, with tabs or without */
    has(entity: WindowId): this is Node<Leaf> {
        return this.is_leaf() && this.inner.entities.some(other => entity === other);
    }

    /** Whether this is a leaf with tabs that holds the window */
    is_in_stack(entity: WindowId): this is Node<Leaf> {
        return this.has(entity) && this.inner.tabbed;
    }

    /** Asks if this branch is the branch we are looking for */
    is_branch(branch: Branch): boolean {
        return this.inner.kind === NodeKind.BRANCH && this.inner.branch === branch;
    }

    /** Whether this is a leaf without tabs, which holds only this window */
    is_window(entity: WindowId): this is Node<Leaf> {
        return this.has(entity) && !this.inner.tabbed;
    }

    /** The window of a leaf without tabs, or null for any other node */
    lone_window(): WindowId | null {
        return this.is_leaf() && !this.inner.tabbed ? (this.inner.entities[0] ?? null) : null;
    }

    /** Calculates the future arrangement of windows in this node */
    measure(layout: Layout, parent: Branch, area: Rect) {
        switch (this.inner.kind) {
            case NodeKind.BRANCH:
                const branch = this.inner.branch;
                if (!branch.detached) {
                    branch.measure(layout, area);
                }

                break;
            case NodeKind.LEAF:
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
