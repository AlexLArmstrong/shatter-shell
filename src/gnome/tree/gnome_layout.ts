import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { TilingMode } from '../../core/common/tiling_mode.js';
import type { Migrations } from '../../core/desktop/migrations.js';
import type { Migration } from '../../core/desktop/monitor_changes.js';
import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { Movement } from '../../core/geometry/movement.js';
import type { Forest } from '../../core/tree/forest.js';
import type { Fork } from '../../core/tree/fork.js';
import type { Layout } from '../../core/tree/node.js';
import type { Grab } from '../../core/windows/grab.js';
import type { Window } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeOverlay } from '../tiler/gnome_overlay.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';

import { resize } from '../../core/tree/resize.js';
import * as Trees from '../../core/tree/trees.js';
import { Log } from '../common/log.js';
import { TAB_HEIGHT_UNSCALED } from './gnome_tab_bar.js';

export class GnomeLayout {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly windows: Windows<GShatterWindow>,
        private readonly sizes: LayoutSizes,
        private readonly grab: Grab,
        private readonly tiling_mode: TilingMode,
        private readonly overlay: GnomeOverlay,
        private readonly gnome_windows: GnomeWindows,
    ) {}

    layout(forest: Forest): Layout {
        return forest.layout({
            gap_inner_half: this.sizes.gap_inner_half,
            tab_height: () => this.sizes.scale * TAB_HEIGHT_UNSCALED,
            manually_moved: () => this.grab.window !== null || this.tiling_mode.resizing,
        });
    }

    measure(forest: Forest, fork: Fork, area: Mtk.Rectangle) {
        fork.measure(this.layout(forest), area);
    }

    tile(forest: Forest, fork: Fork, area: Mtk.Rectangle) {
        this.measure(forest, fork, area);
        this.arrange(forest);
    }

    resize(forest: Forest, fork: Fork, window: WindowId, movement: Movement, rect: Mtk.Rectangle) {
        resize(forest, this.layout(forest), fork, window, movement, rect);
    }

    arrange(forest: Forest) {
        for (const [window_id, r] of forest.requested) {
            const window = this.windows.get(window_id);
            if (!window) continue;

            let on_complete = () => {
                if (!window.handle.actor_exists()) return;
            };

            if (this.tiling_mode.window !== null) {
                if (this.tiling_mode.window === window_id) {
                    on_complete = () => {
                        this.overlay.place(window.handle.frame());

                        if (!window.handle.actor_exists()) return;
                    };
                }
            }

            this.move(window, r.rect, on_complete);
        }

        forest.requested.clear();

        for (const [stack] of forest.stack_updates.splice(0)) {
            stack.bar?.update();
        }
    }

    migrate(forest: Forest, migrations: Migrations, step: Migration<Fork, MonitorID>) {
        const windows = [];
        for (const leaf of forest.iter(step.tree)) {
            if (!leaf.is_leaf()) continue;

            for (const handle of leaf.inner.windows) {
                const window = this.windows.get(handle.id);
                if (window) windows.push(window);
            }
        }

        for (const window of windows) this.gnome_windows.size_signals_block(window);

        const workspace = migrations.apply(this.layout(forest), step);
        for (const window of windows) window.handle.meta.change_workspace_by_index(workspace, true);
        this.arrange(forest);

        for (const window of windows) this.gnome_windows.size_signals_unblock(window);
    }

    fit(forest: Forest, fork: Fork) {
        Trees.fit(forest, this.layout(forest), fork);

        const lone = fork.left.lone_window();
        const window = lone === null ? null : this.windows.get(lone.id);
        if (window) window.handle.smart_gapped = fork.smart_gapped;

        this.arrange(forest);
    }

    private move(window: Window<GShatterWindow>, rect: Mtk.Rectangle, on_complete: () => void) {
        if (!(window.handle.meta instanceof Meta.Window)) {
            Log.error(`attempting to a window window_id in a tree which lacks a Meta.Window`);
            return;
        }

        const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();

        if (!actor) {
            Log.warn(`Window(${window.id}) does not have an actor, and therefore cannot be moved`);
            return;
        }

        this.gnome_windows.size_signals_block(window);
        window.handle.move(rect, () => {
            on_complete();
            this.gnome_windows.size_signals_unblock(window);
        });
    }
}
