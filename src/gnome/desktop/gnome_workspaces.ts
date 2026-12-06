import GLib from 'gi://GLib';

import type { FocusHistory } from '../../core/windows/focus_history.js';
import type { Window } from '../../core/windows/window.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { ShellSignals } from '../common/shell_signals.js';
import type { GnomeTilingMode } from '../tiler/gnome_tiling_mode.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { GnomeMonitors } from './gnome_monitors.js';
import type { MutterDesktop } from './mutter_desktop.js';

import { place_of } from '../../core/desktop/desktop.js';
import { GnomeTabBar } from '../tree/gnome_tab_bar.js';

/**
 * The GNOME side of the workspaces: it connects to mutter's signals about them, and carries out what
 * the extension decides when the user switches workspace, a window moves to another one, or one is
 * added or removed.
 */
export class GnomeWorkspaces {
    /** The pending update of the trees after workspace changes, if one has been asked for */
    private changes: number | null = null;

    constructor(
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly signals: ShellSignals,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<GShatterWindow>,
        private readonly focus_history: FocusHistory<WindowId, WorkspaceID>,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
        private readonly gnome_monitors: GnomeMonitors,
        private readonly gnome_tiling_mode: GnomeTilingMode,
    ) {}

    attach() {
        const manager = global.workspace_manager;

        this.signals.connect(manager, () => manager.connect('active-workspace-changed', () => this.on_switched()));
        this.signals.connect(manager, () => manager.connect('workspace-removed', () => this.on_removed()));
        this.signals.connect(manager, () =>
            manager.connect('workspace-added', () => this.gnome_monitors.skip_next_update()),
        );
    }

    /** Handles the windows that mutter moves to another workspace */
    listen() {
        this.gnome_windows.events.on('moved_workspace', window => this.on_window_moved(window));
    }

    cancel() {
        if (this.changes !== null) {
            GLib.source_remove(this.changes);
            this.changes = null;
        }
    }

    /** Activates a window on the workspace the user switched to, as {@link Windows.to_activate} picks it */
    private on_switched() {
        this.main_loop.later(() => {
            this.gnome_tiling_mode.exit_modes();
            this.restack();

            const focused = this.gnome_windows.get_focused_window();
            const workspace = this.desktop.active_workspace();
            const window = this.windows.to_activate(
                workspace,
                focused?.handle.same_workspace() ? focused : null,
                this.focus_history,
                () => this.windows_on(workspace),
            );
            if (!window) return;

            this.gnome_windows.on_focused(window);
            window.handle.request_activate(true);
            this.focus_history.restart_from(window.id);
        });
    }

    /** The managed windows on a workspace, in mutter's order */
    private *windows_on(workspace: WorkspaceID): Generator<Window<GShatterWindow>> {
        for (const meta of global.workspace_manager.get_workspace_by_index(workspace)?.list_windows() ?? []) {
            const window = this.gnome_windows.get_window(meta);
            if (window) yield window;
        }
    }

    /** Handles a window that mutter moved to another workspace, as {@link Windows.workspace_moved} says */
    on_window_moved(window: Window<GShatterWindow>) {
        if (!this.gnome_auto_tiling.gnome_forest) return;

        const move = this.windows.workspace_moved(
            window,
            this.rules,
            this.gnome_auto_tiling.gnome_forest.forest.is_tiled(window.handle),
        );

        if (move.tree === 'settle') {
            this.schedule_changes();
        } else if (move.tree === 'tile') {
            this.gnome_auto_tiling.gnome_forest.attach_to_workspace(window, place_of(window.handle));
        }

        if (move.unminimize) {
            this.gnome_windows.size_signals_block(window);
            window.handle.meta.unminimize();
            this.gnome_windows.size_signals_unblock(window);
        }
    }

    /**
     * Mutter renumbers the workspaces after the one removed, which trees needn't follow, as they keep
     * the workspace itself rather than its index.
     */
    private on_removed() {
        this.restack();
        this.schedule_changes();

        // Fix phantom apps in dash
        const to_delete = [];
        for (const [window_id, window] of this.windows.entries()) {
            if (window.handle.actor_exists()) continue;

            if (this.gnome_auto_tiling.gnome_forest) {
                this.gnome_auto_tiling.gnome_forest.detach_window(window.handle);
            } else {
                to_delete.push(window_id);
            }
        }

        for (const window_id of to_delete) this.windows.delete(window_id);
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
            this.gnome_auto_tiling.gnome_forest?.handle_workspace_changes();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Places every stack's tab bar after a workspace switch, once, when the main loop is next idle.
     * Each stack also places its own on every restack. Mutter shows every window of the new
     * workspace, and each window that a stack hides hides itself again.
     */
    private restack() {
        const source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this.main_loop.timeouts.delete(source);
            if (this.gnome_auto_tiling.gnome_forest) {
                for (const bar of this.gnome_auto_tiling.gnome_forest.forest.bars()) {
                    if (bar instanceof GnomeTabBar) bar.restack();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        this.main_loop.timeouts.add(source);
    }
}
