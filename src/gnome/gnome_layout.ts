import Meta from 'gi://Meta';

import type { Forest } from '../core/forest.js';
import type { Fork } from '../core/fork.js';
import type { Rect } from '../core/geom.js';
import type { Migrations } from '../core/migrations.js';
import type { Migration } from '../core/monitor_changes.js';
import type { Movement } from '../core/movement.js';
import type { Layout, NodeStack } from '../core/node.js';
import type { Window } from '../core/window.js';
import type { Ext } from '../extension.js';
import type { MutterWindow } from './mutter_window.js';

import { Log } from '../log.js';
import { type Stack, TAB_HEIGHT_UNSCALED } from '../stack.js';

/**
 * The GNOME side of the tree: it lays the trees out with the extension's sizes, moves the windows to
 * where the tree puts them, and moves trees to other monitors.
 */
export class GnomeLayout {
    constructor(private readonly ext: Ext) {}

    /** The layout of `forest`'s trees, with the extension's sizes, and whether the user is moving a window */
    layout(forest: Forest<Stack>): Layout {
        const { ext } = this;
        return forest.layout({
            gap_inner_half: ext.sizes.gap_inner_half,
            tab_height: () => ext.sizes.scale * TAB_HEIGHT_UNSCALED,
            manually_moved: () => ext.grab.window !== null || ext.tiling_mode.resizing,
        });
    }

    /** Works out where the windows of the tree from `fork` go, in `area` */
    measure(forest: Forest<Stack>, fork: Fork, area: Rect) {
        fork.measure(this.layout(forest), area);
    }

    /** Lays out the tree from `fork` in `area`, and moves its windows there */
    tile(forest: Forest<Stack>, fork: Fork, area: Rect) {
        this.measure(forest, fork, area);
        this.arrange(forest);
    }

    /** Resizes the tree around a window that the user resized by `movement` to `rect` */
    resize(forest: Forest<Stack>, fork: Fork, window: WindowId, movement: Movement, rect: Rect) {
        forest.resize(this.layout(forest), fork, window, movement, rect);
    }

    /** Moves every window to where the tree put it, and places the tab bars that need it */
    arrange(forest: Forest<Stack>) {
        const { ext } = this;
        for (const [entity, r] of forest.requested) {
            const window = ext.windows.get(entity);
            if (!window) continue;

            let on_complete = () => {
                if (!window.handle.actor_exists()) return;
            };

            if (ext.tiling_mode.window !== null) {
                if (ext.tiling_mode.window === entity) {
                    on_complete = () => {
                        ext.overlay.place(window.handle.rect());

                        if (!window.handle.actor_exists()) return;
                    };
                }
            }

            this.move(window, r.rect, on_complete);
        }

        forest.requested.clear();

        for (const [stack] of forest.stack_updates.splice(0)) {
            this.update_stack(forest, stack);
        }
    }

    /** Draws a stack again from the tree, and places its tab bar if it has been measured */
    update_stack(forest: Forest<Stack>, stack: NodeStack) {
        const container = forest.view_of(stack);
        if (!container) return;

        // Only what differs from the last time is changed, so a retile leaves the windows as they are
        container.sync();
        if (stack.rect) container.update_positions(stack.rect);
    }

    /** Moves the tree of one step of `migrations` to its monitor and workspace, along with its windows */
    migrate(forest: Forest<Stack>, migrations: Migrations<Stack>, step: Migration<Fork, MonitorID>) {
        const { ext } = this;

        const windows = [];
        for (const leaf of forest.iter(step.tree)) {
            if (!leaf.is_leaf()) continue;

            for (const entity of leaf.inner.entities) {
                const window = ext.windows.get(entity);
                if (window) windows.push(window);
            }
        }

        for (const window of windows) ext.gnome_windows.size_signals_block(window);

        const workspace = migrations.apply(this.layout(forest), step);
        for (const window of windows) window.handle.meta.change_workspace_by_index(workspace, true);
        this.arrange(forest);

        for (const window of windows) ext.gnome_windows.size_signals_unblock(window);
    }

    /** Fits a tree to a work area, as {@link Forest.fit} does, and moves its windows there */
    fit(forest: Forest<Stack>, fork: Fork) {
        forest.fit(this.layout(forest), fork);

        const lone = fork.left.lone_window();
        const window = lone === null ? null : this.ext.windows.get(lone);
        if (window) window.handle.smart_gapped = fork.smart_gapped;

        this.arrange(forest);
    }

    /** Moves a window, ignoring the size changes that this makes */
    private move(window: Window<MutterWindow>, rect: Rect, on_complete: () => void) {
        const { ext } = this;
        if (!(window.handle.meta instanceof Meta.Window)) {
            Log.error(`attempting to a window entity in a tree which lacks a Meta.Window`);
            return;
        }

        const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();

        if (!actor) {
            Log.warn(`Window(${window.entity}) does not have an actor, and therefore cannot be moved`);
            return;
        }

        ext.gnome_windows.size_signals_block(window);
        window.handle.move(rect, () => {
            on_complete();
            ext.gnome_windows.size_signals_unblock(window);
        });
    }
}
