import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import type { TreeEnv } from './core/forest.js';
import type { ExtEvent } from './events.js';
import type { Indicator } from './panel_settings.js';

import * as auto_tiler from './auto_tiler.js';
import * as Config from './config.js';
import { Fork } from './core/fork.js';
import * as node from './core/node.js';
import * as Events from './events.js';
import * as Executor from './executor.js';
import * as exec from './executor.js';
import * as Focus from './focus.js';
import { GnomeGrab } from './gnome/gnome_grab.js';
import { GnomeLayout } from './gnome/gnome_layout.js';
import { GnomeSizes } from './gnome/gnome_sizes.js';
import { GnomeWindows } from './gnome/gnome_windows.js';
import * as mutter from './gnome/mutter_window.js';
import { MutterWorkspaces } from './gnome/mutter_workspaces.js';
import * as Keybindings from './keybindings.js';
import * as Lib from './lib.js';
import * as PanelSettings from './panel_settings.js';
import * as Settings from './settings.js';
import * as stack from './stack.js';
import * as Tiling from './tiling.js';
import * as utils from './utils.js';

const display = global.display;
const wom = global.workspace_manager;

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
const { GlobalEvent, WindowEventType } = Events;
const { cursor_rect } = Lib;
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const { layoutManager, overview, panel, screenShield } = Main;
import type { Misc } from '@girs/gnome-shell';

import { ScreenShield } from 'resource:///org/gnome/shell/ui/screenShield.js';

import type { Rect } from './core/geom.js';
import type { TabBars } from './core/node.js';

import { FocusHistory } from './core/focus_history.js';
import * as geom from './core/geom.js';
import { Grab } from './core/grab.js';
import { LayoutSizes } from './core/layout_sizes.js';
import {
    type Migration as MonitorMigration,
    type MonitorInfo,
    lowest_unused_workspace,
    monitor_changes,
    plan_migrations,
    unchanged_monitors,
    workspace_on,
} from './core/monitor_changes.js';
import { Signals } from './core/signals.js';
import { type TilingRules, Window } from './core/window.js';
import { Windows } from './core/windows.js';
import { GnomeAutoTiling } from './gnome/gnome_auto_tiling.js';
import { GnomeExceptions } from './gnome/gnome_exceptions.js';
import { GnomeTheme } from './gnome/gnome_theme.js';
import { Log } from './log.js';
import { get_current_path } from './paths.js';
const { monitorID, workspaceID } = Lib;

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

interface Injection<T extends object, K extends keyof T = keyof T> {
    object: T;
    method: K;
    func: T[K];
}

export class Ext {
    extension: ShatterShellExtension | null;

    /** Runs the registered events from the event loop */
    private readonly executor = new Executor.GLibExecutor<ExtEvent>();

    /** Mechanism for managing keybindings */
    keybindings: Keybindings.Keybindings = new Keybindings.Keybindings(this);

    /** Manage interactions with GSettings */
    settings: Settings.ExtensionSettings = new Settings.ExtensionSettings();

    // Widgets

    /** An overlay which shows a preview of where a window will be moved */
    overlay = new St.BoxLayout({ style_class: 'shatter-shell-overlay', visible: false });

    // State

    /** Animate window movements */
    animate_windows: boolean = true;

    readonly conf: Config.Config;

    /** Loads the extension's stylesheet that goes with GNOME's color scheme */
    readonly gnome_theme = new GnomeTheme(this.settings, func => this.register_fn(func));

    /** Set when the display configuration has been triggered for execution */
    displays_updating: SignalID | null = null;

    /** The known display configuration, for tracking monitor removals and changes */
    displays: [primaryMonitor: MonitorID, monitors: Map<MonitorID, MonitorInfo<Mtk.Rectangle>>] = [
        monitorID(global.display.get_primary_monitor()),
        new Map<MonitorID, MonitorInfo<Mtk.Rectangle>>(),
    ];

    /** The sizes in pixels that the layout uses: the gaps, the snap-to-grid cells, and the scale factor */
    readonly sizes = new LayoutSizes(St.ThemeContext.get_for_stage(global.stage).scale_factor);

    /** Opens the floating exceptions, and applies them to the windows */
    readonly gnome_exceptions: GnomeExceptions;

    /** The window that the user is grabbing, if any */
    readonly grab = new Grab();

    /** Connects GNOME's grabs to {@link grab} */
    readonly gnome_grab = new GnomeGrab(this, this.grab);

    /** Reads the gaps and the scale factor, and lays the trees out again when they change */
    readonly gnome_sizes = new GnomeSizes(this);
    /** Connects GNOME's windows to {@link windows} */
    readonly gnome_windows = new GnomeWindows(this);

    /** Lays out the tree and moves its windows in GNOME */
    readonly gnome_layout = new GnomeLayout(this);

    /** A display config update is triggered on a workspace addition */
    ignore_display_update: boolean = false;

    /** Functions replaced in GNOME */
    injections: {
        screen_unlock?: Injection<ScreenShield, 'deactivate'>;
    } = {};

    /** Misc GLib timeouts that will need to be removed when the extension is `disable`d. */
    readonly timeouts = new Set<number>();

    /** The pending update of the trees after workspace changes, if one has been asked for */
    private workspace_changes: number | null = null;

    /** Which windows were focused most recently, overall and on each workspace */
    readonly focus_history = new FocusHistory<WindowId, WorkspaceID>((a, b) => a === b);

    /** Initially set to true when the extension is initializing */
    init: boolean = true;

    was_locked: boolean = false;

    private workareas_update: SignalID | null = null;

    /** The signals connected to global objects, which are disconnected when the extension is disabled */
    private readonly signals = new Signals<GObject.Object | Misc.signals.EventEmitter>();

    /** Draws the tab bars of the tree's tabbed leaves again */
    readonly tab_bars: TabBars = {
        update: leaf => this.auto_tiler?.update_stack(this, leaf),
    };

    /** What the tree needs from the extension */
    readonly tree_env: TreeEnv = {
        workspaces: new MutterWorkspaces(),
        tabs: this.tab_bars,
        sizes: this.sizes,
        has_window: window => this.windows.has(window),
        has_focus: window => this.windows.get(window)?.handle.meta.has_focus() ?? false,
        primary_monitor: () => monitorID(global.display.get_primary_monitor()),
        active_workspace: () => global.workspace_manager.get_active_workspace(),
        warn: message => Log.warn(message),
    };

    /** The settings that decide which windows may be tiled */
    readonly rules: TilingRules = {
        oversized: () => [this.settings.get_oversized_window_width(), this.settings.get_oversized_window_height()],
        shall_float: (wm_class, title) => this.conf.window_shall_float(wm_class, title),
    };

    /** The movements that have been queued for windows */
    movements: Map<WindowId, Rect> = new Map();

    /** The windows that are snapped to the grid */
    snapped: Set<WindowId> = new Set();

    /** Every window that the extension manages */
    readonly windows = new Windows<mutter.MutterWindow>();

    // Systems

    /** Manages automatic tiling behaviors in the shell */
    auto_tiler: auto_tiler.AutoTiler | null = null;

    /** Switches auto-tiling on and off */
    readonly gnome_auto_tiling = new GnomeAutoTiling(this.settings, this);

    /** Performs focus selections */
    focus_selector: Focus.FocusSelector = new Focus.FocusSelector();

    /** Calculates window placements when tiling and focus-switching */
    tiler: Tiling.Tiler = new Tiling.Tiler(this);

    constructor(extension: ShatterShellExtension, conf: Config.Config) {
        this.extension = extension;

        this.load_settings();

        this.conf = conf;
        this.gnome_exceptions = new GnomeExceptions(conf, this);
    }

    // System interface

    /** Queues an event, to be run from the event loop */
    register(event: ExtEvent) {
        this.executor.wake(event => this.run(event), event);
    }

    /** Registers a generic callback to be executed in the event loop. */
    register_fn(callback: () => void, name?: string) {
        this.register({ tag: 'callback', callback, name });
    }

    /** Executes an event on the system */
    run(event: ExtEvent) {
        switch (event.tag) {
            case 'callback':
                event.callback();
                break;

            case 'window_move': {
                const window = event.window;

                /** Validate that the window's actor still exists. */
                if (!window.handle.actor_exists()) return;

                const movement = this.movements.get(window.entity);
                if (!movement) return;
                this.movements.delete(window.entity);

                const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();
                if (!actor) {
                    this.auto_tiler?.detach_window(this, window.entity);
                    return;
                }

                window.handle.settle();
                const { x, y, width, height } = movement;

                window.handle.meta.move_resize_frame(true, x, y, width, height);
                window.handle.meta.move_frame(true, x, y);

                if (window.handle.activate_after_move) {
                    window.handle.activate_after_move = false;
                    window.handle.request_activate();
                }
                break;
            }

            case 'window_event':
                const win = event.window;

                /** Validate that the window's actor still exists. */
                if (!win.handle.actor_exists()) return;

                switch (event.event) {
                    case WindowEventType.Maximize:
                        this.gnome_grab.cancel();
                        this.gnome_windows.on_maximize(win);
                        break;

                    case WindowEventType.Minimize:
                        this.gnome_grab.cancel();
                        this.gnome_windows.on_minimize(win);
                        break;

                    case WindowEventType.Size:
                        if (this.auto_tiler && !win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) {
                            this.auto_tiler.reflow(this, win.entity);
                        }
                        break;

                    case WindowEventType.Workspace:
                        this.on_workspace_changed(win);
                        break;

                    case WindowEventType.Fullscreen:
                        if (this.auto_tiler) {
                            const attachment = this.auto_tiler.attached.get(win.entity);
                            if (attachment) {
                                if (!win.handle.meta.is_fullscreen()) {
                                    this.auto_tiler.reflow(this, win.entity);
                                    if (win.handle.stack !== null) {
                                        this.auto_tiler.forest.stacks.get(win.handle.stack)?.set_visible(true);
                                    }
                                } else {
                                    // not full screened
                                    if (win.handle.stack !== null) {
                                        this.auto_tiler.forest.stacks.get(win.handle.stack)?.set_visible(false);
                                    }
                                }
                            }
                        }

                        break;
                }

                break;

            /** Window Create Event */
            case 'window_create':
                const actor = event.window.get_compositor_private<Meta.WindowActor | null>();
                if (!actor) return;

                this.gnome_windows.on_window_create(event.window, actor);
                break;

            /** Stateless global events */
            case 'global':
                switch (event.event) {
                    case GlobalEvent.MonitorsChanged:
                        this.update_display_configuration(false);
                        break;

                    case GlobalEvent.OverviewShown:
                        this.on_overview_shown();
                        break;
                }

                break;
        }
    }

    // Extension methods

    active_monitor(): MonitorID {
        return monitorID(display.get_current_monitor());
    }

    active_workspace(): WorkspaceID {
        const id = wom.get_active_workspace_index();
        return workspaceID(id);
    }

    exit_modes() {
        this.tiler.exit(this);
        this.overlay.visible = false;
    }

    find_unused_workspace(monitor: MonitorID): [WorkspaceID, Meta.Workspace | null] {
        if (!this.auto_tiler) return [0, wom.get_workspace_by_index(0)];

        // The workspaces of the tiled windows on the monitor that stay where they are
        const occupied = [];
        for (const [entity] of this.auto_tiler.attached.iter()) {
            const win = this.windows.get(entity);

            if (win && !win.reassignment && win.handle.monitor_id() === monitor)
                occupied.push(win.handle.workspace_id());
        }

        let id = lowest_unused_workspace(occupied);

        let new_work: Meta.Workspace | null;
        if (id + 1 >= wom.get_n_workspaces()) {
            id = wom.get_n_workspaces();
            new_work = wom.append_new_workspace(true, global.get_current_time());
        } else {
            new_work = wom.get_workspace_by_index(id);
        }

        return [workspaceID(id), new_work];
    }

    focus_left() {
        this.stack_select(
            (id, stack) => (id === 0 ? null : stack.tabs[id - 1]?.entity),
            () => this.focus_selector.left(this, null)?.handle.request_activate(),
        );
    }

    focus_right() {
        this.stack_select(
            (id, stack) => (stack.tabs.length > id + 1 ? stack.tabs[id + 1]?.entity : null),
            () => this.focus_selector.right(this, null)?.handle.request_activate(),
        );
    }

    focus_down() {
        this.focus_selector.down(this, null)?.handle.request_activate();
    }

    focus_up() {
        this.focus_selector.up(this, null)?.handle.request_activate();
    }

    stack_select(select: (id: number, stack: stack.Stack) => WindowId | null | undefined, focus_shift: () => void) {
        const switched = this.stack_switch(stack => {
            const stack_con = this.auto_tiler?.forest.view_of(stack);
            if (stack_con) {
                const id = stack_con.active_id;
                if (id !== -1) {
                    const next = select(id, stack_con);
                    if (next !== null && next !== undefined) {
                        stack_con.activate(next);
                        const window = this.windows.get(next);
                        if (window) {
                            window.handle.request_activate();
                            return true;
                        }
                    }
                }
            }

            return false;
        });

        if (!switched) {
            focus_shift();
        }
    }

    stack_switch(apply: (stack: node.NodeStack) => boolean): boolean {
        if (!this.auto_tiler) return false;

        const window = this.gnome_windows.get_focused_window();
        if (!window) return false;

        const node = this.auto_tiler.find_stack(window.entity);
        return node ? apply(node[1].inner) : false;
    }

    injections_add() {
        const screen_unlock_fn = ScreenShield.prototype['deactivate'];
        this.injections.screen_unlock = {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            object: ScreenShield.prototype as ScreenShield,
            method: 'deactivate',
            func: screen_unlock_fn,
        };
        ScreenShield.prototype['deactivate'] = (animate: boolean) => {
            screen_unlock_fn.apply(screenShield, [animate]);
            this.update_display_configuration(true);
        };
    }

    injections_remove() {
        for (const injection of Object.values(this.injections)) {
            injection.object[injection.method] = injection.func;
        }
        this.injections = {};
    }

    load_settings() {
        this.sizes.set_gap_inner(this.settings.get_gap_inner());
        this.sizes.set_gap_outer(this.settings.get_gap_outer());
        this.sizes.set_column_size(this.settings.get_column_size());
        this.sizes.set_row_size(this.settings.get_row_size());
    }

    monitor_work_area(monitor: MonitorID): Mtk.Rectangle {
        return wom.get_active_workspace().get_work_area_for_monitor(monitor);
    }

    on_active_workspace_changed() {
        this.register_fn(() => {
            this.exit_modes();
            this.restack();

            const activate_window = (window: Window<mutter.MutterWindow>) => {
                this.gnome_windows.on_focused(window);
                window.handle.request_activate(true);
                this.focus_history.restart_from(window.entity);
            };

            const focused = this.gnome_windows.get_focused_window();
            if (focused && focused.handle.same_workspace()) {
                activate_window(focused);
                return;
            }

            // Activate the last-active window on workspace.
            const workspace_id = this.active_workspace();
            const active = this.focus_history.last_on(workspace_id);
            if (active !== null) {
                const window = this.windows.get(active);
                if (window && window.handle.workspace_id() == workspace_id && !window.handle.meta.minimized) {
                    activate_window(window);
                    return;
                }
            }

            // If window was not found, activate the first window on workspace.
            const workspace = wom.get_workspace_by_index(workspace_id);
            if (workspace) {
                for (const win of workspace.list_windows()) {
                    const window = this.gnome_windows.get_window(win);
                    if (window && !window.handle.meta.minimized) {
                        activate_window(window);
                        return;
                    }
                }
            }
        });
    }

    on_overview_shown() {
        this.exit_modes();
        this.gnome_grab.cancel();
    }

    on_workspace_added(_number: number) {
        this.ignore_display_update = true;
    }

    /** Handle workspace change events */
    /**
     * Handles a window that mutter moved to another workspace. A tiled one's tree is brought up to
     * date once the workspace changes have settled, as one move may be part of a larger change, such
     * as a workspace being inserted or removed.
     */
    on_workspace_changed(win: Window<mutter.MutterWindow>) {
        if (this.auto_tiler && !win.floating) {
            if (this.auto_tiler.attached.contains(win.entity)) {
                this.schedule_workspace_changes();
            } else if (win.is_tilable(this.rules)) {
                this.auto_tiler.attach_to_workspace(this, win, this.workspace_id(win));
            }

            if (win.handle.meta.minimized) {
                this.gnome_windows.size_signals_block(win);
                win.handle.meta.unminimize();
                this.gnome_windows.size_signals_unblock(win);
            }
        }
    }

    /**
     * Mutter renumbers the workspaces after the one removed, which trees needn't follow, as they keep
     * the workspace itself rather than its index.
     */
    on_workspace_removed(_number: number) {
        this.restack();
        this.schedule_workspace_changes();

        // Fix phantom apps in dash
        const to_delete = [];
        for (const [entity, window] of this.windows.entries()) {
            if (window.handle.actor_exists()) continue;

            if (this.auto_tiler) {
                this.auto_tiler.detach_window(this, entity);
            } else {
                to_delete.push(entity);
            }
        }

        for (const entity of to_delete) this.windows.delete(entity);
    }

    /**
     * Brings the trees up to date with what happened to the workspaces, once, when the main loop is
     * next idle, by which time the signals for one change have all arrived. Asking again before then
     * changes nothing, and what happened is worked out from how things are by then, so the signals
     * that ask for it may come in any order.
     */
    schedule_workspace_changes() {
        if (this.workspace_changes !== null) return;

        const source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this.workspace_changes = null;
            this.timeouts.delete(source);
            this.auto_tiler?.handle_workspace_changes(this);
            return GLib.SOURCE_REMOVE;
        });

        this.workspace_changes = source;
        this.timeouts.add(source);
    }

    /**
     * Places every stack's tab bar after a workspace switch, once, when the main loop is next idle.
     * Each stack also places its own on every restack. Mutter shows every window of the new
     * workspace, and each window that a stack hides hides itself again.
     */
    restack() {
        const source = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this.timeouts.delete(source);
            if (this.auto_tiler) {
                for (const container of this.auto_tiler.forest.stacks.values()) {
                    container.restack();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        this.timeouts.add(source);
    }

    set_overlay(rect: geom.Rect) {
        this.overlay.x = rect.x;
        this.overlay.y = rect.y;
        this.overlay.width = rect.width;
        this.overlay.height = rect.height;
    }

    /** Begin listening for signals from windows, and add any pre-existing windows. */
    signals_attach() {
        this.gnome_theme.attach(this.signals);

        this.tiler.queue.start(100, movement => {
            movement();
            return true;
        });

        const workspace_manager = wom;

        this.signals.connect(display, () =>
            display.connect('workareas-changed', () => {
                this.update_display_configuration(true);
            }),
        );

        this.signals.connect(this.settings.ext, settings =>
            settings.connect('changed::active-hint', () => this.gnome_windows.show_border_on_focused()),
        );

        this.gnome_sizes.attach(this.signals);

        this.signals.connect(this.settings.mutter, mutter =>
            mutter.connect('changed::workspaces-only-on-primary', () => {
                this.register(Events.global(GlobalEvent.MonitorsChanged));
            }),
        );

        this.signals.connect(layoutManager, () =>
            // @ts-expect-error GObject.Object.connect types are borked
            layoutManager.connect('monitors-changed', () => {
                this.register(Events.global(GlobalEvent.MonitorsChanged));
            }),
        );

        this.signals.connect(sessionMode, () =>
            sessionMode.connect('updated', () => {
                if (indicator) {
                    indicator.button.visible = !sessionMode.isLocked;
                }

                if (sessionMode.isLocked) {
                    this.exit_modes();
                }
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('showing', () => {
                this.register(Events.global(GlobalEvent.OverviewShown));
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('hiding', () => {
                const window = this.gnome_windows.get_focused_window();
                if (window) {
                    this.gnome_windows.on_focused(window);
                }
                this.register(Events.global(GlobalEvent.OverviewHidden));
            }),
        );

        // We have to connect this signal in an idle_add; otherwise work areas stop being calculated
        this.register_fn(() => {
            if (screenShield?.locked) this.update_display_configuration(false);

            this.gnome_windows.attach_focus(this.signals);

            const window = this.gnome_windows.get_focused_window();
            if (window) {
                this.gnome_windows.on_focused(window);
            }

            return false;
        });

        this.gnome_grab.attach(this.signals);
        this.gnome_windows.attach(this.signals);

        this.signals.connect(workspace_manager, () =>
            workspace_manager.connect('active-workspace-changed', () => {
                this.on_active_workspace_changed();
            }),
        );

        this.signals.connect(workspace_manager, () =>
            workspace_manager.connect('workspace-removed', (_, number) => {
                this.on_workspace_removed(number);
            }),
        );

        this.signals.connect(workspace_manager, () =>
            workspace_manager.connect('workspace-added', (_, number) => {
                this.on_workspace_added(number);
            }),
        );

        // Modes

        this.gnome_auto_tiling.restore();

        // Post-init

        if (this.init) {
            for (const window of this.gnome_windows.tab_list(Meta.TabList.NORMAL, null)) {
                this.register({ tag: 'window_create', window: window.handle.meta });
            }

            this.register_fn(() => (this.init = false));
        } else {
            this.gnome_windows.reconnect_each_windows_signals();
        }
    }

    signals_remove() {
        this.signals.disconnect_all();

        this.gnome_windows.detach();

        for (const tag of this.timeouts) {
            GLib.source_remove(tag);
        }
        this.timeouts.clear();
        this.workspace_changes = null;

        this.gnome_grab.cancel();

        if (this.displays_updating !== null) {
            GLib.source_remove(this.displays_updating);
            this.displays_updating = null;
        }

        if (this.workareas_update !== null) {
            GLib.source_remove(this.workareas_update);
            this.workareas_update = null;
        }

        this.tiler.queue.stop();
    }

    // Snaps all windows to the window grid
    snap_windows() {
        for (const window of this.windows.values()) {
            if (window.is_tilable(this.rules)) this.tiler.snap(this, window);
        }
    }

    /** Switch to a workspace by its index */
    switch_to_workspace(id: WorkspaceID) {
        this.workspace_by_id(id)?.activate(global.get_current_time());
    }

    /** Calls a function once windows are no longer queued for movement. */
    when_movements_empty(func: () => void) {
        if (this.movements.size === 0) {
            return func();
        }
        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            if (this.movements.size === 0) {
                func();
                this.timeouts.delete(source);
                return GLib.SOURCE_REMOVE;
            } else {
                return GLib.SOURCE_CONTINUE;
            }
        });
        this.timeouts.add(source);
    }

    should_ignore_workspace(monitor: MonitorID): boolean {
        return this.settings.get_workspaces_only_on_primary() && monitor !== global.display.get_primary_monitor();
    }

    update_display_configuration(workareas_only: boolean) {
        if (!this.auto_tiler || sessionMode.isLocked) return;

        if (this.ignore_display_update) {
            this.ignore_display_update = false;
            return;
        }

        // Ignore the update if there are no monitors to assign to
        if (layoutManager.monitors.length === 0) return;

        const primary_display = monitorID(global.display.get_primary_monitor());

        const primary_display_ready = (ext: Ext): boolean => {
            const area = global.display.get_monitor_geometry(primary_display);
            const work_area = ext.monitor_work_area(primary_display);
            return !(area.width === work_area.width && area.height === work_area.height);
        };

        function displays_ready(): boolean {
            const monitors = global.display.get_n_monitors();
            if (monitors === 0) return false;

            for (let i = 0; i < monitors; i += 1) {
                const display = global.display.get_monitor_geometry(i);
                if (display.width < 1 || display.height < 1) return false;
            }

            return true;
        }

        if (!displays_ready() || !primary_display_ready(this)) {
            if (this.displays_updating !== null) return;
            if (this.workareas_update !== null) {
                GLib.source_remove(this.workareas_update);
                this.workareas_update = null;
            }

            this.workareas_update = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                this.register_fn(() => {
                    this.update_display_configuration(workareas_only);
                });

                this.workareas_update = null;
                return GLib.SOURCE_REMOVE;
            });

            return;
        }

        // Update every tree on each display with the new dimensions
        const update_tiling = () => {
            if (!this.auto_tiler) return;

            for (const f of this.auto_tiler.forest.forks.values()) {
                if (!f.is_toplevel) continue;

                const area = this.monitor_work_area(f.monitor);

                f.smart_gapped = false;
                f.set_area(area.copy());
                this.auto_tiler.update_toplevel(this, f, f.monitor, this.settings.get_smart_gaps());
            }
        };

        type Migration = MonitorMigration<Fork, MonitorID, Mtk.Rectangle>;

        const apply_migrations = (migrations: Migration[], claimed: Set<MonitorID>) => {
            if (!migrations.length) return;

            new exec.OnceExecutor<Migration, Migration[]>(migrations).start(
                500,
                ({ tree: fork, monitor, work_area, moved }) => {
                    const workspace = moved
                        ? workspace_on(monitor, claimed, monitor => this.find_unused_workspace(monitor)[0])
                        : fork.workspace;

                    this.gnome_layout.migrate(forest, fork, work_area, monitor, workspace);
                    fork.set_ratio(fork.length() / 2);

                    return true;
                },
                () => update_tiling(),
            );
        };

        function mark_for_reassignment(ext: Ext, fork: Fork) {
            for (const leaf of forest.iter(fork)) {
                if (!leaf.is_leaf()) continue;

                for (const entity of leaf.inner.entities) {
                    const window = ext.windows.get(entity);
                    if (window) window.reassignment = true;
                }
            }
        }

        const [old_primary, old_displays] = this.displays;

        // Each tiled window's monitor before, which is its tree's, and now
        const placements = function* (ext: Ext): Generator<[MonitorID, MonitorID]> {
            for (const [entity, w] of ext.windows.entries()) {
                if (!w.handle.actor_exists() || !ext.auto_tiler?.attached.contains(entity)) continue;

                yield [ext.placement(w)[0], w.handle.monitor_id()];
            }
        };

        // Records which monitor's trees had their windows moved to what new monitor
        const changes = monitor_changes(placements(this), old_primary, primary_display);

        // Fetch a new list of monitors
        const updated = new Map<MonitorID, MonitorInfo<Mtk.Rectangle>>();

        for (const mon of layoutManager.monitors) {
            const area = new Mtk.Rectangle({ x: mon.x, y: mon.y, width: mon.width, height: mon.height });
            const ws = this.monitor_work_area(monitorID(mon.index));

            updated.set(monitorID(mon.index), { area, ws });
        }

        const forest = this.auto_tiler.forest;

        if (old_displays.size === updated.size) {
            update_tiling();

            this.displays = [primary_display, updated];

            return;
        }

        this.displays = [primary_display, updated];

        if (utils.map_eq(old_displays, updated)) {
            return;
        }

        if (this.displays_updating !== null) {
            GLib.source_remove(this.displays_updating);
            this.displays_updating = null;
        }

        if (this.workareas_update !== null) {
            GLib.source_remove(this.workareas_update);
            this.workareas_update = null;
        }

        // Delay actions in case of temporary connection loss
        this.displays_updating = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            (() => {
                if (!this.auto_tiler) return;

                const toplevels = Array.from(forest.forks.values()).filter(f => f.is_toplevel);
                const migrations = plan_migrations(toplevels, changes, this.displays[1]);

                for (const migration of migrations) {
                    if (migration.moved) migration.tree.workspace = 0;
                    mark_for_reassignment(this, migration.tree);
                }

                apply_migrations(migrations, unchanged_monitors(changes));

                return;
            })();

            this.displays_updating = null;
            return false;
        });
    }

    cursor_status(): [Mtk.Rectangle, MonitorID] {
        const cursor = cursor_rect();
        const monitor = monitorID(display.get_monitor_index_for_rect(cursor));
        return [cursor, monitor];
    }

    /** Fetch a workspace by its index */
    workspace_by_id(id: WorkspaceID): Meta.Workspace | null {
        return wom.get_workspace_by_index(id);
    }

    /**
     * Where the window belongs. For a tiled window, that's its tree's monitor and workspace, which are
     * our own record and only change when we move the tree. For any other window, it's where mutter has
     * it now. There's no copy of where a window was last seen, which would go stale whenever mutter
     * renumbers workspaces or monitors.
     */
    placement(win: Window<mutter.MutterWindow>): MonitorWorkspaceID {
        const fork = this.auto_tiler?.attached.get(win.entity) ?? null;
        return fork ? [fork.monitor, fork.workspace] : this.workspace_id(win);
    }

    workspace_id(window: Window<mutter.MutterWindow> | null = null): MonitorWorkspaceID {
        const id: MonitorWorkspaceID = window
            ? [window.handle.monitor_id(), window.handle.workspace_id()]
            : [this.active_monitor(), this.active_workspace()];

        if (id[0] < 0) id[0] = monitorID(0);
        if (id[1] < 0) id[1] = 0;

        return id;
    }
}

let ext: Ext | null = null;
let indicator: Indicator | null = null;

export default class ShatterShellExtension extends Extension {
    // oxlint-disable-next-line typescript/no-misused-promises typescript/strict-void-return max-statements
    override async enable() {
        Log.settings = this.getSettings();
        Log.info('enable');

        if (!ext) {
            const config = new Config.Config();
            await config.reload();

            ext = new Ext(this, config);

            ext.register_fn(() => {
                if (ext?.auto_tiler) ext.snap_windows();
            });
        } else {
            ext.extension = this;
        }

        ext.gnome_theme.reload();
        ext.register_fn(() => ext!.gnome_theme.load());

        if (ext.was_locked) {
            ext.was_locked = false;
            return;
        }

        ext.injections_add();
        ext.signals_attach();

        layoutManager.addChrome(ext.overlay);

        if (!indicator) {
            indicator = new PanelSettings.Indicator(ext);
            panel.addToStatusArea('shatter-shell', indicator.button);
        }

        ext.keybindings.enable(ext.keybindings.global).enable(ext.keybindings.window_focus);
        if (ext.settings.get_need_overrides_setup()) {
            const path = get_current_path() + '/shortcuts_dialog/main.js';
            GLib.spawn_command_line_async(`gjs --module "${path}" -- --need-overrides-setup`);
        }

        if (ext.settings.get_tile_by_default()) {
            ext.gnome_auto_tiling.on();
        }
    }

    override disable() {
        Log.info('disable');

        if (ext) {
            if (sessionMode.isLocked) {
                ext.was_locked = true;
                return;
            }

            ext.injections_remove();
            ext.signals_remove();
            ext.exit_modes();
            ext.gnome_windows.hide_all_borders();

            layoutManager.removeChrome(ext.overlay);

            ext.keybindings.disable(ext.keybindings.global).disable(ext.keybindings.window_focus);

            if (ext.auto_tiler) {
                ext.auto_tiler.destroy(ext);
                ext.auto_tiler = null;
            }

            ext.extension = null;
        }

        if (indicator) {
            indicator.destroy();
            indicator = null;
        }

        Log.settings = null;
    }
}
