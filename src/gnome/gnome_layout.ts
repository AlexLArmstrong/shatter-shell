import type Mtk from 'gi://Mtk';

import type { Forest } from '../core/forest.js';
import type { Fork } from '../core/fork.js';
import type { Layout } from '../core/layout.js';
import type { Movement } from '../core/movement.js';
import type { Ext } from '../extension.js';

import { TAB_HEIGHT_UNSCALED } from '../stack.js';

export class GnomeLayout {
    constructor(private readonly ext: Ext) {}

    layout(): Layout {
        const { ext } = this;
        return {
            gap_inner: ext.sizes.gap_inner,
            gap_inner_half: ext.sizes.gap_inner_half,
            tab_height: () => ext.sizes.scale * TAB_HEIGHT_UNSCALED,
            manually_moved: () => ext.grab.window !== null || ext.gnome_tiling_mode.resizing_window,
        };
    }

    /** Measures and arranges windows in the tree from the given fork to the specified area. */
    tile(fork: Fork, area: Mtk.Rectangle) {
        fork.measure(this.layout(), area);
    }

    /** Resize a window from a given fork based on a supplied movement. */
    resize(forest: Forest, fork: Fork, window: WindowID, movement: Movement, rect: Mtk.Rectangle) {
        forest.resize(this.layout(), fork, window, movement, rect);
    }
}
