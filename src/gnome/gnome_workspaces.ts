import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import GLib from 'gi://GLib';

import type { Signals } from '../core/signals.js';
import type { Window } from '../core/window.js';
import type { Ext } from '../extension.js';
import type { MutterWindow } from './mutter_window.js';

import { place_of } from '../core/desktop.js';

/**
 * The GNOME side of the workspaces: it connects to mutter's signals about them, and carries out what
 * the extension decides when the user switches workspace, a window moves to another one, or one is
 * added or removed.
 */
export class GnomeWorkspaces {
    /** The pending update of the trees after workspace changes, if one has been asked for */
    private changes: number | null = null;

    constructor(private readonly ext: Ext) {}

    /** Connects to mutter's signals about the workspaces */
    attach(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        const { ext } = this;
        const manager = global.workspace_manager;

        signals.connect(manager, () => manager.connect('active-workspace-changed', () => this.on_switched()));
        signals.connect(manager, () => manager.connect('workspace-removed', () => this.on_removed()));
        signals.connect(manager, () => manager.connect('workspace-added', () => ext.gnome_monitors.skip_next_update()));
    }

    /** Handles the windows that mutter moves to another workspace */
    listen() {
        this.ext.gnome_windows.events.on('moved_workspace', window => this.on_window_moved(window));
    }

    /** Stops the pending update of the trees */
    cancel() {
        if (this.changes !== null) {
            GLib.source_remove(this.changes);
            this.changes = null;
        }
    }

    /** Activates a window on the workspace the user switched to, as {@link Windows.to_activate} picks it */
    private on_switched() {
        const { ext } = this;
        ext.main_loop.later(() => {
            ext.gnome_tiling_mode.exit_modes();
            this.restack();

            const focused = ext.gnome_windows.get_focused_window();
            const workspace = ext.desktop.active_workspace();
            const window = ext.windows.to_activate(
                workspace,
                focused?.handle.same_workspace() ? focused : null,
                ext.focus_history,
                () => this.windows_on(workspace),
            );
            if (!window) return;

            ext.gnome_windows.on_focused(window);
            window.handle.request_activate(true);
            ext.focus_history.restart_from(window.entity);
        });
    }

    /** The managed windows on a workspace, in mutter's order */
    private *windows_on(workspace: WorkspaceID): Generator<Window<MutterWindow>> {
        for (const meta of global.workspace_manager.get_workspace_by_index(workspace)?.list_windows() ?? []) {
            const window = this.ext.gnome_windows.get_window(meta);
            if (window) yield window;
        }
    }

    /** Handles a window that mutter moved to another workspace, as {@link Windows.workspace_moved} says */
    on_window_moved(window: Window<MutterWindow>) {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest) return;

        const move = ext.windows.workspace_moved(
            window,
            ext.rules,
            ext.gnome_auto_tiling.gnome_forest.forest.is_tiled(window.entity),
        );

        if (move.tree === 'settle') {
            this.schedule_changes();
        } else if (move.tree === 'tile') {
            ext.gnome_auto_tiling.gnome_forest.attach_to_workspace(window, place_of(window.handle));
        }

        if (move.unminimize) {
            ext.gnome_windows.size_signals_block(window);
            window.handle.meta.unminimize();
            ext.gnome_windows.size_signals_unblock(window);
        }
    }

    /**
     * Mutter renumbers the workspaces after the one removed, which trees needn't follow, as they keep
     * the workspace itself rather than its index.
     */
    private on_removed() {
        const { ext } = this;
        this.restack();
        this.schedule_changes();

        // Fix phantom apps in dash
        const to_delete = [];
        for (const [entity, window] of ext.windows.entries()) {
            if (window.handle.actor_exists()) continue;

            if (ext.gnome_auto_tiling.gnome_forest) {
                ext.gnome_auto_tiling.gnome_forest.detach_window(entity);
            } else {
                to_delete.push(entity);
            }
        }

        for (const entity of to_delete) ext.windows.delete(entity);
    }

    /**
     * Brings the trees up to date with what happened to the workspaces, once, when the main loop is
     * next idle, by which time the signals for one change have all arrived. Asking again before then
     * changes nothing, and what happened is worked out from how things are by then, so the signals
     * that ask for it may come in any order.
     */
    private schedule_changes() {
        if (this.changes !== null) return;

        this.changes = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this.changes = null;
            this.ext.gnome_auto_tiling.gnome_forest?.handle_workspace_changes();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Places every stack's tab bar after a workspace switch, once, when the main loop is next idle.
     * Each stack also places its own on every restack. Mutter shows every window of the new
     * workspace, and each window that a stack hides hides itself again.
     */
    private restack() {
        const { ext } = this;
        const source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            ext.main_loop.timeouts.delete(source);
            if (ext.gnome_auto_tiling.gnome_forest) {
                for (const container of ext.gnome_auto_tiling.gnome_forest.forest.stacks.values()) {
                    container.restack();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        ext.main_loop.timeouts.add(source);
    }
}
