import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import type { ExtEvent } from './events.js';
import type { Indicator } from './panel_settings.js';

import * as auto_tiler from './auto_tiler.js';
import * as Config from './config.js';
import * as Events from './events.js';
import * as Executor from './executor.js';
import * as exec from './executor.js';
import * as Focus from './focus.js';
import { Fork } from './fork.js';
import { GnomeGrab } from './gnome/gnome_grab.js';
import { GnomeSizes } from './gnome/gnome_sizes.js';
import * as mutter from './gnome/mutter_window.js';
import * as Keybindings from './keybindings.js';
import * as Lib from './lib.js';
import * as node from './node.js';
import * as PanelSettings from './panel_settings.js';
import * as Settings from './settings.js';
import * as stack from './stack.js';
import * as Tiling from './tiling.js';
import * as utils from './utils.js';

const display = global.display;
const wim = global.window_manager;
const wom = global.workspace_manager;

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
const { GlobalEvent, WindowEventType } = Events;
const { cursor_rect } = Lib;
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const { layoutManager, modalActorFocusStack, overview, panel, screenShield } = Main;
import type { Misc } from '@girs/gnome-shell';

import { ScreenShield } from 'resource:///org/gnome/shell/ui/screenShield.js';

import type { Rect } from './core/geom.js';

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

    private size_requests: Map<GObject.Object, SignalID> = new Map();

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
    windows: Map<WindowId, Window<mutter.MutterWindow>> = new Map();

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
                        this.on_maximize(win);
                        break;

                    case WindowEventType.Minimize:
                        this.gnome_grab.cancel();
                        this.on_minimize(win);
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

                this.on_window_create(event.window, actor);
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

    active_window_list(): Array<Window<mutter.MutterWindow>> {
        const workspace = wom.get_active_workspace();
        return this.tab_list(Meta.TabList.NORMAL_ALL, workspace);
    }

    active_workspace(): WorkspaceID {
        const id = wom.get_active_workspace_index();
        return workspaceID(id);
    }

    /** Connects to a window signal and records it in the window's signals and tilable signals. */
    connect_meta(
        win: Window<mutter.MutterWindow>,
        signal: keyof Meta.Window.SignalSignatures,
        callback: () => void,
    ): number {
        const id = win.handle.meta.connect(signal, () => {
            if (win.handle.actor_exists()) callback();
        });

        win.handle.signals.push(id);
        win.handle.tilable_signals.push(id);

        return id;
    }

    /**
     * Connects an event that only calls `func` if the window isn't {@link MutterWindow.blocked}.
     *
     * See also {@link size_signals_block} and {@link size_signals_unblock}.
     */
    connect_size_signal(
        win: Window<mutter.MutterWindow>,
        signal: keyof Meta.Window.SignalSignatures,
        func: () => void,
    ): number {
        return this.connect_meta(win, signal, () => {
            if (!win.blocked) func();
        });
    }

    /**
     * Connects the relevant signals on every known window,
     * used when the extension is re-enabled.
     */
    reconnect_each_windows_signals() {
        for (const window of this.windows.values()) {
            this.disconnect_tilable_window_signals(window);
            window.handle.bind_window_events();
            window.handle.was_tilable = false;
            window.handle.reconsider_tiling(false);
        }
    }

    connect_tilable_window_signals(win: Window<mutter.MutterWindow>) {
        const debounce_size_event = () => {
            const old = this.size_requests.get(win.handle.meta) ?? 0;
            if (old) {
                GLib.source_remove(old);
            }

            const new_s = GLib.timeout_add(GLib.PRIORITY_LOW, 150, () => {
                this.register(Events.window_event(win, WindowEventType.Size));
                this.size_requests.delete(win.handle.meta);
                return GLib.SOURCE_REMOVE;
            });
            this.size_requests.set(win.handle.meta, new_s);
        };

        this.connect_meta(win, 'workspace-changed', () => {
            this.register(Events.window_event(win, WindowEventType.Workspace));
        });
        this.connect_meta(win, 'notify::main-monitor', () => {
            this.register(Events.window_event(win, WindowEventType.Workspace));
        });

        this.connect_size_signal(win, 'size-changed', debounce_size_event);
        this.connect_size_signal(win, 'position-changed', debounce_size_event);

        this.connect_size_signal(win, 'notify::minimized', () => {
            this.register(Events.window_event(win, WindowEventType.Minimize));
        });
    }

    disconnect_tilable_window_signals(win: Window<mutter.MutterWindow>) {
        for (const signal of win.handle.tilable_signals) {
            win.handle.meta.disconnect(signal);

            const i = win.handle.signals.indexOf(signal);
            if (i !== -1) win.handle.signals.splice(i, 1);
        }
        win.handle.tilable_signals = [];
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

    get_focused_window(): Window<mutter.MutterWindow> | null {
        const meta = display.get_focus_window() as Meta.Window | null;
        return meta ? this.get_window(meta) : null;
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

        const window = this.get_focused_window();
        if (!window) return false;

        const node = this.auto_tiler.find_stack(window.entity);
        return node ? apply(node[1].inner) : false;
    }

    /** Fetches the window component from the entity associated with the metacity window metadata. */
    get_window(meta: Meta.Window): Window<mutter.MutterWindow> | null {
        const entity = this.window_entity(meta);
        return entity === null ? null : (this.windows.get(entity) ?? null);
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
                this.on_focused(window);
                window.handle.request_activate(true);
                this.focus_history.restart_from(window.entity);
            };

            const focused = this.get_focused_window();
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
                    const window = this.get_window(win);
                    if (window && !window.handle.meta.minimized) {
                        activate_window(window);
                        return;
                    }
                }
            }
        });
    }

    on_destroy(win: WindowId) {
        // Exit tiling adjustment mode on window destroy.
        if (this.tiler.window !== null && win == this.tiler.window) this.tiler.exit(this);

        this.focus_history.forget(win);

        const window = this.windows.get(win);
        if (!window) return;

        const stack = window.handle.stack;

        window.handle.destroying = true;

        // Disconnect all signals on this window
        for (const signal of window.handle.signals) window.handle.meta.disconnect(signal);
        window.handle.signals = [];
        window.handle.tilable_signals = [];

        if (this.auto_tiler) {
            const entity = this.auto_tiler.attached.get(win);
            if (entity) {
                const fork = entity;
                if (fork?.right && fork.right.is_window(win)) {
                    const entity = fork.right.inner.entities[0]!;

                    this.windows.get(entity)?.handle.request_activate();
                }
            }
        }

        const stack_node = this.auto_tiler?.find_stack(win)?.[1].inner;

        if (this.auto_tiler) this.auto_tiler.detach_window(this, win);

        // If destroyed window belonged to a stack, ensure that the next window
        // to be focused is also a window in the same stack
        if (this.auto_tiler && stack !== null) {
            const stack_object = this.auto_tiler.forest.stacks.get(stack);
            const prev = this.focus_history.current;
            if (stack_object && prev !== null) {
                const prev_window = this.windows.get(prev);
                if (prev_window) {
                    if (prev_window.handle.stack !== stack) {
                        this.focus_history.restart_from(stack_object.active);
                        this.windows.get(stack_object.active)?.handle.request_activate();
                    }
                }
            } else if (
                !stack_object
                && prev !== null
                && this.windows.has(prev)
                && stack_node?.kind === node.NodeKind.STACK
            ) {
                // The stack dissolved, leaving just this window
                const remaining = stack_node.entities[0];
                if (remaining !== undefined && remaining !== win && remaining !== prev) {
                    this.focus_history.restart_from(remaining);
                    this.windows.get(remaining)?.handle.request_activate();
                }
            }
        }

        this.movements.delete(win);
        this.windows.delete(win);
    }

    /** Triggered when a window has been focused */
    on_focused(win: Window<mutter.MutterWindow>) {
        // Track history of focused windows, but do not permit duplicates.
        this.focus_history.focused(win.entity, this.active_workspace());

        this.size_signals_unblock(win);

        if (this.gnome_exceptions.picking) {
            this.gnome_exceptions.add(win);
        }

        // Update the active tab in the stack.
        if (null !== this.auto_tiler && null !== win.handle.stack) {
            ext?.auto_tiler?.forest.stacks.get(win.handle.stack)?.activate(win.entity);
        }

        this.unmaximize_workspace(win);

        this.show_border_on_focused();

        const previous = this.focus_history.previous;
        if (this.auto_tiler && win.is_tilable(this.rules) && previous !== null) {
            const prev = this.windows.get(previous);
            const is_attached = this.auto_tiler.attached.contains(previous);

            if (
                prev
                && prev !== win
                && is_attached
                && prev.handle.actor_exists()
                && prev.handle.name() !== win.handle.name()
                && prev.handle.workspace_id() === win.handle.workspace_id()
            ) {
                if (prev.handle.rect().contains_rect(win.handle.rect())) {
                    if (prev.handle.is_maximized()) {
                        prev.handle.meta.unmaximize();
                    }
                } else if (prev.handle.stack != null) {
                    prev.handle.meta.unmaximize();
                    this.auto_tiler.forest.stacks.get(prev.handle.stack)?.restack();
                }
            }
        }

        if (this.conf.log_on_focus) {
            let msg =
                `focused Window(${win.entity}) {\n`
                + `  class: "${win.handle.meta.get_wm_class()}",\n`
                + `  monitor: ${win.handle.monitor_id()},\n`
                + `  name: ${win.handle.name()},\n`
                + `  rect: ${geom.fmt(win.handle.rect())},\n`
                + `  workspace: ${win.handle.workspace_id()},\n`
                + `  stack: ${win.handle.stack},\n`;

            if (this.auto_tiler) {
                msg += `  fork: (${this.auto_tiler.attached.get(win.entity)?.id}),\n`;
            }

            Log.debug(msg + '}');
        }
    }

    /** Remembers where a window was before it was first tiled, to put it back there when it's untiled */
    on_tile_attach(window: WindowId) {
        const w = this.windows.get(window);
        if (w && w.prev_rect === null) {
            w.prev_rect = w.handle.meta.get_frame_rect();
        }
    }

    on_tile_detach(win: WindowId) {
        if (!this.settings.get_untile_reset_windows()) return;
        const window = this.windows.get(win);
        if (window?.prev_rect && !window.ignore_detach) {
            this.register(Events.window_move(this, window, window.prev_rect));
            window.prev_rect = null;
        }
    }

    show_border_on_focused() {
        const focus = this.get_focused_window();
        for (const win of this.windows.values()) {
            if (win != focus) win.handle.hide_border();
        }
        if (focus) focus.handle.show_border();
    }

    hide_all_borders() {
        for (const win of this.windows.values()) {
            win.handle.hide_border();
        }
    }

    maximized_on_active_display(): boolean {
        const aws = this.workspace_id();
        for (const window of this.windows.values()) {
            if (!window.handle.actor_exists()) continue;

            const wws = this.workspace_id(window);
            if (aws[0] === wws[0] && aws[1] === wws[1]) {
                if (window.handle.is_maximized()) return true;
            }
        }

        return false;
    }

    /** Unmaximize any maximized windows on the same workspace. */
    unmaximize_workspace(win: Window<mutter.MutterWindow>) {
        if (this.auto_tiler) {
            if (!win.is_tilable(this.rules)) {
                return;
            }

            const mon = win.handle.monitor_id();
            const work = win.handle.workspace_id();

            for (const compare of this.windows.values()) {
                const is_same_space = compare.handle.monitor_id() === mon && compare.handle.workspace_id() === work;

                if (
                    is_same_space
                    && !compare.floating
                    && compare.handle.is_maximized()
                    && win.entity !== compare.entity
                ) {
                    compare.handle.meta.unmaximize();
                }
            }
        }
    }

    /** Handle window maximization notifications */
    on_maximize(win: Window<mutter.MutterWindow>) {
        if (win.handle.is_maximized()) {
            // Raise maximized to top so stacks won't appear over them.
            const actor = win.handle.meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) global.window_group.set_child_above_sibling(actor, null);

            this.on_monitor_changed(win, () => {
                win.ignore_detach = true;
                this.auto_tiler?.detach_window(this, win.entity);
            });
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.register_fn(() => {
                if (this.auto_tiler) {
                    const fork_ent = this.auto_tiler.attached.get(win.entity);
                    if (fork_ent) {
                        const fork = fork_ent;
                        if (fork) this.auto_tiler.tile(this, fork, fork.area);
                    }
                }
            });
        }
    }

    /** Handle window minimization notifications */
    on_minimize(win: Window<mutter.MutterWindow>) {
        if (this.get_focused_window() == win && this.settings.get_active_hint()) {
            if (win.handle.meta.minimized) {
                win.handle.hide_border();
            } else {
                this.show_border_on_focused();
            }
        }

        if (this.auto_tiler) {
            if (win.handle.meta.minimized) {
                const attached = this.auto_tiler.attached.get(win.entity);
                if (!attached) return;

                const fork = attached;
                if (!fork) return;

                let attachment: boolean | number;
                if (win.handle.stack !== null) {
                    attachment = win.handle.stack;
                } else {
                    attachment = fork.left.is_window(win.entity);
                }

                win.handle.was_attached_to = [attached, attachment];
                this.auto_tiler.detach_window(this, win.entity);
            } else if (!win.floating) {
                if (win.handle.was_attached_to) {
                    const [entity, attachment] = win.handle.was_attached_to;
                    delete win.handle.was_attached_to;

                    const tiler = this.auto_tiler;

                    // The fork may have left the tree while the window was minimized
                    const fork = entity;
                    if (!fork.detached) {
                        if (typeof attachment === 'boolean') {
                            tiler.forest.attach_fork(this, fork, win.entity, attachment);
                            tiler.tile(this, fork, fork.area);
                            return;
                        } else {
                            const stack = tiler.forest.stacks.get(attachment);
                            if (stack) {
                                const stack_info = tiler.find_stack(stack.active);
                                if (stack_info) {
                                    const stack_node: node.NodeStack = stack_info[1].inner;

                                    tiler.forest.on_attach(win.entity);
                                    node.stack_insert(this, stack_node, win.entity, true);
                                    stack.activate(win.entity);
                                    tiler.tile(this, fork, fork.area);
                                    return;
                                }
                            }
                        }
                    }
                }

                this.auto_tiler.auto_tile(this, win, false);
            }
        }
    }

    /** Handles the event of a window moving from one monitor to another. */
    on_monitor_changed(
        win: Window<mutter.MutterWindow>,
        func: (exp_mon: MonitorID | null, act_mon: MonitorID, act_work: WorkspaceID) => void,
    ) {
        const actual_monitor = win.handle.monitor_id();
        const actual_workspace = win.handle.workspace_id();
        const [expected_monitor, expected_workspace] = this.placement(win);

        if (expected_monitor != actual_monitor || actual_workspace != expected_workspace) {
            func(expected_monitor, actual_monitor, actual_workspace);
        }
    }

    on_overview_shown() {
        this.exit_modes();
        this.gnome_grab.cancel();
    }

    on_window_create(window: Meta.Window, actor: Meta.WindowActor) {
        const win = this.get_window(window);
        if (!win) return;

        actor.connect('destroy', () => {
            if (win.handle.border) {
                win.handle.border.destroy();
                win.handle.border = null;
            }

            this.on_destroy(win.entity);

            return false;
        });

        win.handle.reconsider_tiling(false);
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
                this.size_signals_block(win);
                win.handle.meta.unminimize();
                this.size_signals_unblock(win);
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

        this.signals.connect(wim, () =>
            wim.connect('size-change', (_, actor, event) => {
                if (!this.auto_tiler) return;

                const meta = actor.get_meta_window();
                if (!meta) return;
                const win = this.get_window(meta);
                if (!win) return;

                if (event === Meta.SizeChange.MAXIMIZE || event === Meta.SizeChange.UNMAXIMIZE) {
                    this.register(Events.window_event(win, WindowEventType.Maximize));
                } else {
                    this.register(Events.window_event(win, WindowEventType.Fullscreen));
                }
            }),
        );

        this.signals.connect(this.settings.ext, settings =>
            settings.connect('changed::active-hint', () => this.show_border_on_focused()),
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
                const window = this.get_focused_window();
                if (window) {
                    this.on_focused(window);
                }
                this.register(Events.global(GlobalEvent.OverviewHidden));
            }),
        );

        // We have to connect this signal in an idle_add; otherwise work areas stop being calculated
        this.register_fn(() => {
            if (screenShield?.locked) this.update_display_configuration(false);

            this.signals.connect(display, () =>
                display.connect('notify::focus-window', () => {
                    // Disallow refocus if a modal window is active
                    if (Main.modalCount !== 0 && modalActorFocusStack.length) {
                        const { actor } = modalActorFocusStack[0]!;
                        if (!('style_class' in actor)) return;
                        if (actor.style_class !== 'switcher-popup') return;
                    }

                    const refocus_tiled_window = () => {
                        // Re-focus a window that was unfocused.
                        let window: Window<mutter.MutterWindow> | null = null;
                        for (const entity of this.focus_history.recent()) {
                            window = this.windows.get(entity) ?? null;
                            if (window) break;
                        }

                        if (
                            window
                            && window.handle.same_monitor()
                            && window.handle.same_workspace()
                            && !window.handle.meta.minimized
                        ) {
                            window.handle.request_activate(false);
                        } else {
                            this.hide_all_borders();
                        }
                    };

                    // Delay in case the focused window was not focused yet.
                    // Note: Fixes Intellij IDE windows.
                    this.register_fn(() => {
                        const meta_window = global.display.get_focus_window() as Meta.Window | null;

                        if (meta_window) {
                            const shell_window = this.get_window(meta_window);

                            if (shell_window) {
                                // Avoid re-focusing a window that's already focused.
                                if (
                                    !this.focus_history.is_current(shell_window.entity)
                                    && !shell_window.handle.meta.minimized
                                ) {
                                    this.on_focused(shell_window);
                                }
                            } else if (!meta_window.is_override_redirect()) {
                                // Prevent focusing desktop extension in auto-tiler mode
                                if (this.auto_tiler && meta_window.window_type === Meta.WindowType.DESKTOP) {
                                    refocus_tiled_window();
                                } else {
                                    // This section fixes Steam's sub-menus.
                                    meta_window.activate(global.get_current_time());
                                }
                            }
                        } else if (this.auto_tiler) {
                            refocus_tiled_window();
                        }
                    });
                }),
            );

            const window = this.get_focused_window();
            if (window) {
                this.on_focused(window);
            }

            return false;
        });

        this.signals.connect(display, () =>
            display.connect('window-created', (_, window) => {
                this.register({ tag: 'window_create', window });
            }),
        );

        this.gnome_grab.attach(this.signals);

        this.signals.connect(wim, () =>
            wim.connect('switch-workspace', () => {
                this.hide_all_borders();
            }),
        );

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

        // Bind show desktop and remove the active hint
        this.signals.connect(workspace_manager, () =>
            workspace_manager.connect('showing-desktop-changed', () => {
                this.hide_all_borders();
                this.focus_history.clear();
            }),
        );

        // Modes

        this.gnome_auto_tiling.restore();

        // Post-init

        if (this.init) {
            for (const window of this.tab_list(Meta.TabList.NORMAL, null)) {
                this.register({ tag: 'window_create', window: window.handle.meta });
            }

            this.register_fn(() => (this.init = false));
        } else {
            this.reconnect_each_windows_signals();
        }
    }

    signals_remove() {
        this.signals.disconnect_all();

        for (const win of this.windows.values()) {
            for (const signal of win.handle.signals) win.handle.meta.disconnect(signal);
            win.handle.signals = [];
            win.handle.tilable_signals = [];
        }

        for (const win of this.windows.values()) win.handle.unwatch_shows();

        for (const [_meta, tag] of this.size_requests) {
            GLib.source_remove(tag);
        }
        this.size_requests.clear();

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

    size_signals_block(win: Window<mutter.MutterWindow>) {
        win.blocked = true;
    }

    size_signals_unblock(win: Window<mutter.MutterWindow>) {
        win.blocked = false;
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

    tab_list(tablist: Meta.TabList, workspace: Meta.Workspace | null): Array<Window<mutter.MutterWindow>> {
        const windows = display.get_tab_list(tablist, workspace);

        const matched = [];

        for (const window of windows) {
            const win = this.get_window(window);
            if (win) matched.push(win);
        }

        return matched;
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

                    fork.migrate(this, forest, work_area, monitor, workspace);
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

    /** Fetches the window entity which is associated with the metacity window metadata. */
    window_entity(meta: Meta.Window): WindowId | null {
        const entity = meta.get_stable_sequence();
        if (this.windows.has(entity)) return entity;

        // If not found, create a new entity with a MutterWindow component.
        const actor = meta.get_compositor_private<Meta.WindowActor | null>();
        if (!actor) return null;

        // Only permit normal, dialog, and modal dialogs
        const window_type = meta.get_window_type();
        if (
            window_type !== Meta.WindowType.NORMAL
            && window_type !== Meta.WindowType.DIALOG
            && window_type !== Meta.WindowType.MODAL_DIALOG
        ) {
            return null;
        }

        const window_app = mutter.window_tracker.get_window_app(meta) as Shell.App | null;
        if (!window_app) return null;

        const win = new Window(new mutter.MutterWindow(entity, meta, window_app, this));
        this.windows.set(entity, win);

        const grab_focus = () => {
            this.when_movements_empty(() => {
                const window = this.windows.get(entity);
                if (window) this.register_fn(() => window.handle.request_activate(false));
            });
        };

        if (this.auto_tiler && !win.handle.meta.minimized && win.is_tilable(this.rules)) {
            const id = actor.connect('first-frame', () => {
                this.auto_tiler?.auto_tile(this, win, this.init);
                grab_focus();
                actor.disconnect(id);
            });
        } else {
            grab_focus();
        }

        return entity;
    }

    /** Returns the tilable window(s) that the mouse pointer is currently hovering above. */
    *windows_at_pointer(cursor: Mtk.Rectangle, monitor: MonitorID, workspace: WorkspaceID) {
        for (const window of this.windows.values()) {
            if (
                !window.handle.actor_exists()
                || window.handle.monitor_id() != monitor
                || window.handle.workspace_id() != workspace
            )
                continue;
            if (window.is_tilable(this.rules) && window.handle.rect().contains_rect(cursor)) yield window;
        }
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
            ext.hide_all_borders();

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
