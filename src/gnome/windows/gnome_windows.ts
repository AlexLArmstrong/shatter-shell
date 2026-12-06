import type GObject from 'gi://GObject';
import type Mtk from 'gi://Mtk';
import type Shell from 'gi://Shell';

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Rect } from '../../core/geometry/geom.js';
import type { FocusHistory } from '../../core/windows/focus_history.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { MainLoop } from '../common/main_loop.js';
import type { ShellSignals } from '../common/shell_signals.js';
import type { MutterDesktop } from '../desktop/mutter_desktop.js';
import type { Config } from '../settings/config.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GShatterWindow } from './g_shatter_window.js';

import { Events } from '../../core/common/events.js';
import { here, place_of } from '../../core/desktop/desktop.js';
import * as geom from '../../core/geometry/geom.js';
import { Window } from '../../core/windows/window.js';
import { Windows } from '../../core/windows/windows.js';
import { Log } from '../common/log.js';
import * as mutter from './g_shatter_window.js';

const display = global.display;
const wom = global.workspace_manager;
const wim = global.window_manager;
const { modalActorFocusStack } = Main;

/**
 * What happens to the managed windows, which the parts above GnomeWindows listen to, so that it
 * doesn't need to know them
 */
export type WindowEvents = {
    /**
     * A window was added. A listener that takes over focuses it with `focus` itself, such as once it
     * has tiled it, and otherwise it's focused once no window is queued to move any more.
     */
    created: [window: Window<mutter.GShatterWindow>, actor: Meta.WindowActor, focus: () => void];
    /** A window is going, while it's still in the tree */
    destroyed: [window: Window<mutter.GShatterWindow>];
    focused: [window: Window<mutter.GShatterWindow>];
    /** The focus went to no window, or to the desktop. A listener that takes over puts it back. */
    focus_lost: [];
    /** A window was maximized or unmaximized */
    maximized: [window: Window<mutter.GShatterWindow>];
    /** A window went fullscreen, or left it */
    fullscreened: [window: Window<mutter.GShatterWindow>];
    /** A tilable window was resized or moved, and has settled */
    resized: [window: Window<mutter.GShatterWindow>];
    /** A tilable window was minimized or shown again */
    minimized: [window: Window<mutter.GShatterWindow>];
    /** Mutter moved a tilable window to another workspace */
    moved_workspace: [window: Window<mutter.GShatterWindow>];
    /** Whether a window may be tiled changed */
    tilable_changed: [window: Window<mutter.GShatterWindow>, tilable: boolean];
};

/**
 * The GNOME side of the windows that the extension manages: it connects to mutter's signals about
 * them, creates and forgets them, and carries out what the Windows service decides when they're
 * focused, minimized, maximized or closed. What the parts above it do then, they do as they listen
 * to its {@link WindowEvents}.
 */
export class GnomeWindows {
    readonly events = new Events<WindowEvents>();

    /** Where windows are queued to move, until they're moved */
    readonly movements = new Map<WindowId, Rect>();

    private readonly size_requests: Map<GObject.Object, SignalID> = new Map();

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly conf: Config,
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly signals: ShellSignals,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<GShatterWindow>,
        private readonly focus_history: FocusHistory<WindowId, WorkspaceID>,
        private readonly make_handle: (window_id: WindowId, meta: Meta.Window, app: Shell.App) => mutter.GShatterWindow,
    ) {}

    /** Connects to mutter's signals about windows */
    attach() {
        this.signals.connect(this.settings.ext, settings =>
            settings.connect('changed::active-hint', () => this.show_border_on_focused()),
        );

        this.signals.connect(wim, () =>
            wim.connect('size-change', (_, actor, event) => {
                const meta = actor.get_meta_window();
                if (!meta) return;
                const win = this.get_window(meta);
                if (!win) return;

                if (event === Meta.SizeChange.MAXIMIZE || event === Meta.SizeChange.UNMAXIMIZE) {
                    this.later(win, () => this.events.emit('maximized', win));
                } else {
                    this.later(win, () => this.events.emit('fullscreened', win));
                }
            }),
        );

        this.signals.connect(display, () =>
            display.connect('window-created', (_, window) => {
                this.add_later(window);
            }),
        );

        // Mutter reorders the window actors whenever it restacks, which can leave the border of the
        // focused window anywhere among them
        this.signals.connect(display, () =>
            display.connect('restacked', () => {
                this.get_focused_window()?.handle.border.restack();
            }),
        );

        this.signals.connect(wim, () =>
            wim.connect('switch-workspace', () => {
                this.hide_all_borders();
            }),
        );

        this.signals.connect(wom, () =>
            wom.connect('showing-desktop-changed', () => {
                this.hide_all_borders();
                this.focus_history.clear();
            }),
        );
    }

    /** Connects to mutter's changes of focus, which only works once the shell is idle after starting */
    attach_focus() {
        this.signals.connect(display, () =>
            display.connect('notify::focus-window', () => {
                // Disallow refocus if a modal window is active
                if (Main.modalCount !== 0 && modalActorFocusStack.length) {
                    const { actor } = modalActorFocusStack[0]!;
                    if (!('style_class' in actor)) return;
                    if (actor.style_class !== 'switcher-popup') return;
                }

                // Delay in case the focused window was not focused yet.
                // Note: Fixes Intellij IDE windows.
                this.main_loop.later(() => {
                    const meta_window = global.display.get_focus_window() as Meta.Window | null;
                    const focused =
                        meta_window === null
                            ? null
                            : (this.get_window(meta_window) ?? {
                                  override_redirect: meta_window.is_override_redirect(),
                                  desktop: meta_window.window_type === Meta.WindowType.DESKTOP,
                              });

                    const change = this.windows.focus_changed(focused, this.focus_history);
                    switch (change.kind) {
                        case 'focused':
                            this.on_focused(change.window);
                            break;
                        case 'lost':
                            if (!this.events.emit('focus_lost') && change.activate) {
                                meta_window?.activate(global.get_current_time());
                            }
                            break;
                        case 'activate':
                            meta_window?.activate(global.get_current_time());
                            break;
                    }
                });
            }),
        );
    }

    /** Puts the focus back on the window that had it last, if it's shown where the user is */
    refocus() {
        const window = this.windows.refocus_target(this.focus_history);

        if (window && window.handle.same_monitor() && window.handle.same_workspace() && !window.handle.meta.minimized) {
            window.handle.request_activate(false);
        } else {
            this.hide_all_borders();
        }
    }

    /** Disconnects from every window, and stops the pending size updates */
    detach() {
        for (const win of this.windows.values()) {
            for (const signal of win.handle.signals) win.handle.meta.disconnect(signal);
            win.handle.signals = [];
            win.handle.tilable_signals = [];
            win.handle.visibility.unwatch_shows();
        }

        for (const [_meta, tag] of this.size_requests) {
            GLib.source_remove(tag);
        }
        this.size_requests.clear();
    }

    active_window_list(): Array<Window<mutter.GShatterWindow>> {
        const workspace = wom.get_active_workspace();
        return this.tab_list(Meta.TabList.NORMAL_ALL, workspace);
    }

    /** Connects to a window signal, which is disconnected with the window's tilable signals */
    connect_meta(
        win: Window<mutter.GShatterWindow>,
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
     * Connects an event that only calls `func` if the window isn't {@link GShatterWindow.blocked}.
     *
     * See also {@link size_signals_block} and {@link size_signals_unblock}.
     */
    connect_size_signal(
        win: Window<mutter.GShatterWindow>,
        signal: keyof Meta.Window.SignalSignatures,
        func: () => void,
    ): number {
        return this.connect_meta(win, signal, () => {
            if (!win.blocked) func();
        });
    }

    /** Connects the signals of every window again, as the extension is enabled again */
    reconnect_each_windows_signals() {
        for (const window of this.windows.values()) {
            this.disconnect_tilable_window_signals(window);
            window.handle.bind_window_events();
            window.handle.was_tilable = false;
            this.reconsider(window, false);
        }
    }

    /** Calls a function once no window is queued to move any more */
    private when_moved(func: () => void) {
        if (this.movements.size === 0) {
            func();
            return;
        }

        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            if (this.movements.size !== 0) return GLib.SOURCE_CONTINUE;

            func();
            this.main_loop.timeouts.delete(source);
            return GLib.SOURCE_REMOVE;
        });
        this.main_loop.timeouts.add(source);
    }

    /** Runs `react` from the main loop, once it's idle, if the window is still there by then */
    private later(win: Window<mutter.GShatterWindow>, react: () => void) {
        this.main_loop.later(() => {
            if (win.handle.actor_exists()) react();
        });
    }

    /** Adds a window that mutter created, once the main loop is idle, if it has an actor by then */
    add_later(meta: Meta.Window) {
        this.main_loop.later(() => {
            const actor = meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) this.on_window_create(meta, actor);
        });
    }

    /** Queues a movement of the window to `rect`, which is carried out once the main loop is idle */
    move_later(window: Window<mutter.GShatterWindow>, rect: Rect) {
        this.movements.set(window.id, rect);
        this.main_loop.later(() => this.move(window));
    }

    /** Carries out the movement queued for the window, if there still is one */
    move(window: Window<mutter.GShatterWindow>) {
        // A window without its actor any more has gone
        if (!window.handle.actor_exists()) return;

        const movement = this.movements.get(window.id);
        if (!movement) return;
        this.movements.delete(window.id);

        window.handle.visibility.settle();
        const { x, y, width, height } = movement;

        window.handle.meta.move_resize_frame(true, x, y, width, height);
        window.handle.meta.move_frame(true, x, y);

        if (window.handle.activate_after_move) {
            window.handle.activate_after_move = false;
            window.handle.request_activate();
        }
    }

    connect_tilable_window_signals(win: Window<mutter.GShatterWindow>) {
        const debounce_size_event = () => {
            const old = this.size_requests.get(win.handle.meta) ?? 0;
            if (old) {
                GLib.source_remove(old);
            }

            const new_s = GLib.timeout_add(GLib.PRIORITY_LOW, 150, () => {
                this.later(win, () => this.events.emit('resized', win));
                this.size_requests.delete(win.handle.meta);
                return GLib.SOURCE_REMOVE;
            });
            this.size_requests.set(win.handle.meta, new_s);
        };

        this.connect_meta(win, 'workspace-changed', () => {
            this.later(win, () => this.events.emit('moved_workspace', win));
        });
        this.connect_meta(win, 'notify::main-monitor', () => {
            this.later(win, () => this.events.emit('moved_workspace', win));
        });

        this.connect_size_signal(win, 'size-changed', debounce_size_event);
        this.connect_size_signal(win, 'position-changed', debounce_size_event);

        this.connect_size_signal(win, 'notify::minimized', () => {
            this.later(win, () => this.on_minimize(win));
        });
    }

    disconnect_tilable_window_signals(win: Window<mutter.GShatterWindow>) {
        for (const signal of win.handle.tilable_signals) {
            win.handle.meta.disconnect(signal);

            const i = win.handle.signals.indexOf(signal);
            if (i !== -1) win.handle.signals.splice(i, 1);
        }
        win.handle.tilable_signals = [];
    }

    get_focused_window(): Window<mutter.GShatterWindow> | null {
        const meta = display.get_focus_window() as Meta.Window | null;
        return meta ? this.get_window(meta) : null;
    }

    get_window(meta: Meta.Window): Window<mutter.GShatterWindow> | null {
        const window_id = this.window_id(meta);
        return window_id === null ? null : (this.windows.get(window_id) ?? null);
    }

    on_destroy(win: WindowId) {
        this.focus_history.forget(win);

        const window = this.windows.get(win);
        if (!window) return;

        window.handle.destroying = true;

        for (const signal of window.handle.signals) window.handle.meta.disconnect(signal);
        window.handle.signals = [];
        window.handle.tilable_signals = [];

        this.events.emit('destroyed', window);

        this.movements.delete(win);
        this.windows.delete(win);
    }

    on_focused(win: Window<mutter.GShatterWindow>) {
        this.focus_history.focused(win.id, this.desktop.active_workspace());

        this.size_signals_unblock(win);

        this.events.emit('focused', win);

        this.show_border_on_focused();

        if (this.conf.log_on_focus) {
            let msg =
                `focused Window(${win.id}) {\n`
                + `  class: "${win.handle.meta.get_wm_class()}",\n`
                + `  monitor: ${win.handle.monitor_id()},\n`
                + `  name: ${win.handle.name()},\n`
                + `  rect: ${geom.fmt(win.handle.frame())},\n`
                + `  workspace: ${win.handle.workspace_id()},\n`;

            Log.debug(msg + '}');
        }
    }

    show_border_on_focused() {
        const focus = this.get_focused_window();
        for (const win of this.windows.values()) {
            if (win != focus) win.handle.border.hide();
        }
        if (focus) focus.handle.border.show();
    }

    hide_all_borders() {
        for (const win of this.windows.values()) {
            win.handle.border.hide();
        }
    }

    maximized_on_active_display(): boolean {
        const aws = here(this.desktop);
        for (const window of this.windows.values()) {
            if (!window.handle.actor_exists()) continue;

            const wws = place_of(window.handle);
            if (aws[0] === wws[0] && aws[1] === wws[1]) {
                if (window.handle.is_maximized()) return true;
            }
        }

        return false;
    }

    on_minimize(win: Window<mutter.GShatterWindow>) {
        if (this.get_focused_window() == win && this.settings.get_active_hint()) {
            if (win.handle.meta.minimized) {
                win.handle.border.hide();
            } else {
                this.show_border_on_focused();
            }
        }

        this.events.emit('minimized', win);
    }

    on_window_create(window: Meta.Window, actor: Meta.WindowActor) {
        const win = this.get_window(window);
        if (!win) return;

        actor.connect('destroy', () => {
            win.handle.border.destroy();

            this.on_destroy(win.id);

            return false;
        });

        this.reconsider(win, false);
    }

    /**
     * Looks at whether a window may be tiled again, after something about it changed. It connects to the
     * signals that only a tilable window needs, or disconnects from them, and, when `update`, tells the
     * listeners, which tile or untile it.
     */
    reconsider(window: Window<mutter.GShatterWindow>, update: boolean = true) {
        const tilable = window.is_tilable(this.rules);
        if (window.handle.was_tilable === tilable) return;
        window.handle.was_tilable = tilable;

        if (tilable) {
            this.connect_tilable_window_signals(window);
        } else {
            this.disconnect_tilable_window_signals(window);
        }

        if (update) this.events.emit('tilable_changed', window, tilable);
    }

    size_signals_block(win: Window<mutter.GShatterWindow>) {
        win.blocked = true;
    }

    size_signals_unblock(win: Window<mutter.GShatterWindow>) {
        win.blocked = false;
    }

    tab_list(tablist: Meta.TabList, workspace: Meta.Workspace | null): Array<Window<mutter.GShatterWindow>> {
        const windows = display.get_tab_list(tablist, workspace);

        const matched = [];

        for (const window of windows) {
            const win = this.get_window(window);
            if (win) matched.push(win);
        }

        return matched;
    }

    /** The id of a mutter window, which is added to the managed windows the first time it's asked for */
    window_id(meta: Meta.Window): WindowId | null {
        const window_id = meta.get_stable_sequence();
        if (this.windows.has(window_id)) return window_id;

        const actor = meta.get_compositor_private<Meta.WindowActor | null>();
        if (!actor) return null;

        if (!Windows.admits(mutter.window_kind(meta))) return null;

        const window_app = mutter.window_tracker.get_window_app(meta) as Shell.App | null;
        if (!window_app) return null;

        const win = new Window(this.make_handle(window_id, meta, window_app));
        this.windows.add(win);

        const grab_focus = () => {
            this.when_moved(() => {
                const window = this.windows.get(window_id);
                if (window) this.main_loop.later(() => window.handle.request_activate(false));
            });
        };

        if (!this.events.emit('created', win, actor, grab_focus)) grab_focus();

        return window_id;
    }

    /** The windows under the pointer */
    *windows_at_pointer(cursor: Mtk.Rectangle, monitor: MonitorID, workspace: WorkspaceID) {
        for (const window of this.windows.values()) {
            if (
                !window.handle.actor_exists()
                || window.handle.monitor_id() != monitor
                || window.handle.workspace_id() != workspace
            )
                continue;
            if (window.is_tilable(this.rules) && window.handle.frame().contains_rect(cursor)) yield window;
        }
    }
}
