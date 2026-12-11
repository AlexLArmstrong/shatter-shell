import type Mtk from 'gi://Mtk';

import type { Fork } from './fork.js';
import type { Layout, LayoutSource } from './layout.js';
import type { NodeLeaf } from './node.js';

/** Keeps what measuring decided, until it is put on screen. */
export class Placements implements Layout {
    /** Each window's latest place, in the order the windows were first placed. */
    readonly windows = new Map<WindowID, Mtk.Rectangle>();

    /** The leaves whose tab bars need placing, once per measure. */
    readonly leaves: Array<NodeLeaf> = [];

    constructor(private readonly source: LayoutSource) {}

    get gap_inner() {
        return this.source.gap_inner;
    }

    get gap_inner_half() {
        return this.source.gap_inner_half;
    }

    tab_height() {
        return this.source.tab_height();
    }

    manually_moved() {
        return this.source.manually_moved();
    }

    place(window: WindowID, _parent: Fork, rect: Mtk.Rectangle) {
        this.windows.set(window, rect);
    }

    restack(leaf: NodeLeaf) {
        this.leaves.push(leaf);
    }
}
