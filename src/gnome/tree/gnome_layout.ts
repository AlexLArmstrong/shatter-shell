import Meta from 'gi://Meta';

import type { TilingMode } from '../../core/common/tiling_mode.js';
import type { Migrations } from '../../core/desktop/migrations.js';
import type { Migration } from '../../core/desktop/monitor_changes.js';
import type { Rect } from '../../core/geometry/geom.js';
import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { Movement } from '../../core/geometry/movement.js';
import type { Branch } from '../../core/tree/branch.js';
import type { Forest } from '../../core/tree/forest.js';
import type { Layout } from '../../core/tree/node.js';
import type { Grab } from '../../core/windows/grab.js';
import type { Window } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeOverlay } from '../tiler/gnome_overlay.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { MutterWindow } from '../windows/mutter_window.js';

import { resize } from '../../core/tree/resize.js';
import * as Trees from '../../core/tree/trees.js';
import { Log } from '../common/log.js';
import { TAB_HEIGHT_UNSCALED } from './gnome_tab_bar.js';

/**
 * The GNOME side of the tree: it lays the trees out with the extension's sizes, moves the windows to
 * where the tree puts them, and moves trees to other monitors.
 */
export class GnomeLayout {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly windows: Windows<MutterWindow>,
        private readonly sizes: LayoutSizes,
        private readonly grab: Grab,
        private readonly tiling_mode: TilingMode,
        private readonly overlay: GnomeOverlay,
        private readonly gnome_windows: GnomeWindows,
    ) {}

    /** The layout of `forest`'s trees, with the extension's sizes, and whether the user is moving a window */
    layout(forest: Forest): Layout {
        return forest.layout({
            gap_inner_half: this.sizes.gap_inner_half,
            tab_height: () => this.sizes.scale * TAB_HEIGHT_UNSCALED,
            manually_moved: () => this.grab.window !== null || this.tiling_mode.resizing,
        });
    }

    /** Works out where the windows of the tree from `branch` go, in `area` */
    measure(forest: Forest, branch: Branch, area: Rect) {
        branch.measure(this.layout(forest), area);
    }

    /** Lays out the tree from `branch` in `area`, and moves its windows there */
    tile(forest: Forest, branch: Branch, area: Rect) {
        this.measure(forest, branch, area);
        this.arrange(forest);
    }

    /** Resizes the tree around a window that the user resized by `movement` to `rect` */
    resize(forest: Forest, branch: Branch, window: WindowId, movement: Movement, rect: Rect) {
        resize(forest, this.layout(forest), branch, window, movement, rect);
    }

    /** Moves every window to where the tree put it, and places the tab bars that need it */
    arrange(forest: Forest) {
        for (const [entity, r] of forest.requested) {
            const window = this.windows.get(entity);
            if (!window) continue;

            let on_complete = () => {
                if (!window.handle.actor_exists()) return;
            };

            if (this.tiling_mode.window !== null) {
                if (this.tiling_mode.window === entity) {
                    on_complete = () => {
                        this.overlay.place(window.handle.rect());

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

    /** Moves the tree of one step of `migrations` to its monitor and workspace, along with its windows */
    migrate(forest: Forest, migrations: Migrations, step: Migration<Branch, MonitorID>) {
        const windows = [];
        for (const leaf of forest.iter(step.tree)) {
            if (!leaf.is_leaf()) continue;

            for (const entity of leaf.inner.entities) {
                const window = this.windows.get(entity);
                if (window) windows.push(window);
            }
        }

        for (const window of windows) this.gnome_windows.size_signals_block(window);

        const workspace = migrations.apply(this.layout(forest), step);
        for (const window of windows) window.handle.meta.change_workspace_by_index(workspace, true);
        this.arrange(forest);

        for (const window of windows) this.gnome_windows.size_signals_unblock(window);
    }

    /** Fits a tree to a work area, as {@link Trees.fit} does, and moves its windows there */
    fit(forest: Forest, branch: Branch) {
        Trees.fit(forest, this.layout(forest), branch);

        const lone = branch.left.lone_window();
        const window = lone === null ? null : this.windows.get(lone);
        if (window) window.handle.smart_gapped = branch.smart_gapped;

        this.arrange(forest);
    }

    /** Moves a window, ignoring the size changes that this makes */
    private move(window: Window<MutterWindow>, rect: Rect, on_complete: () => void) {
        if (!(window.handle.meta instanceof Meta.Window)) {
            Log.error(`attempting to a window entity in a tree which lacks a Meta.Window`);
            return;
        }

        const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();

        if (!actor) {
            Log.warn(`Window(${window.entity}) does not have an actor, and therefore cannot be moved`);
            return;
        }

        this.gnome_windows.size_signals_block(window);
        window.handle.move(rect, () => {
            on_complete();
            this.gnome_windows.size_signals_unblock(window);
        });
    }
}
