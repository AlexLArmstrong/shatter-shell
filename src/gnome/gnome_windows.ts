import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';
import type Mtk from 'gi://Mtk';
import type Shell from 'gi://Shell';

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Rect } from '../core/geom.js';
import type { Signals } from '../core/signals.js';
import type { Ext } from '../extension.js';

import { here, place_of, placement } from '../core/desktop.js';
import * as geom from '../core/geom.js';
import * as node from '../core/node.js';
import { Window } from '../core/window.js';
import { Windows } from '../core/windows.js';
import { Log } from '../log.js';
import * as mutter from './mutter_window.js';

const display = global.display;
const wom = global.workspace_manager;
const wim = global.window_manager;
const { modalActorFocusStack } = Main;

/**
 * The GNOME side of the windows that the extension manages: it connects to mutter's signals about
 * them, creates and forgets them, and carries out what the Windows service decides when they're
 * focused, minimized, maximized or closed. It works on the tree through Ext until the tree has its
 * own service.
 */
export class GnomeWindows {
    private readonly size_requests: Map<GObject.Object, SignalID> = new Map();

    constructor(private readonly ext: Ext) {}

    /** Connects to mutter's signals about windows */
    attach(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        signals.connect(wim, () =>
            wim.connect('size-change', (_, actor, event) => {
                if (!this.ext.gnome_auto_tiling.gnome_forest) return;

                const meta = actor.get_meta_window();
                if (!meta) return;
                const win = this.get_window(meta);
                if (!win) return;

                if (event === Meta.SizeChange.MAXIMIZE || event === Meta.SizeChange.UNMAXIMIZE) {
                    this.later(win, () => {
                        this.ext.gnome_grab.cancel();
                        this.on_maximize(win);
                    });
                } else {
                    this.later(win, () => this.on_fullscreen(win));
                }
            }),
        );

        signals.connect(display, () =>
            display.connect('window-created', (_, window) => {
                this.add_later(window);
            }),
        );

        signals.connect(wim, () =>
            wim.connect('switch-workspace', () => {
                this.hide_all_borders();
            }),
        );

        // Bind show desktop and remove the active hint
        signals.connect(wom, () =>
            wom.connect('showing-desktop-changed', () => {
                this.hide_all_borders();
                this.ext.focus_history.clear();
            }),
        );
    }

    /** Connects to mutter's changes of focus, which only works once the shell is idle after starting */
    attach_focus(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        signals.connect(display, () =>
            display.connect('notify::focus-window', () => {
                // Disallow refocus if a modal window is active
                if (Main.modalCount !== 0 && modalActorFocusStack.length) {
                    const { actor } = modalActorFocusStack[0]!;
                    if (!('style_class' in actor)) return;
                    if (actor.style_class !== 'switcher-popup') return;
                }

                const refocus_tiled_window = () => {
                    // Re-focus a window that was unfocused.
                    const window = this.ext.windows.refocus_target(this.ext.focus_history);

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
                this.ext.main_loop.later(() => {
                    const meta_window = global.display.get_focus_window() as Meta.Window | null;
                    const focused =
                        meta_window === null
                            ? null
                            : (this.get_window(meta_window) ?? {
                                  override_redirect: meta_window.is_override_redirect(),
                                  desktop: meta_window.window_type === Meta.WindowType.DESKTOP,
                              });

                    const change = this.ext.windows.focus_changed(
                        focused,
                        this.ext.gnome_auto_tiling.gnome_forest !== null,
                        this.ext.focus_history,
                    );
                    switch (change.kind) {
                        case 'focused':
                            this.on_focused(change.window);
                            break;
                        case 'refocus':
                            refocus_tiled_window();
                            break;
                        case 'activate':
                            meta_window?.activate(global.get_current_time());
                            break;
                    }
                });
            }),
        );
    }

    /** Disconnects from every window, and stops the pending size updates */
    detach() {
        for (const win of this.ext.windows.values()) {
            for (const signal of win.handle.signals) win.handle.meta.disconnect(signal);
            win.handle.signals = [];
            win.handle.tilable_signals = [];
            win.handle.unwatch_shows();
        }

        for (const [_meta, tag] of this.size_requests) {
            GLib.source_remove(tag);
        }
        this.size_requests.clear();
    }

    active_window_list(): Array<Window<mutter.MutterWindow>> {
        const workspace = wom.get_active_workspace();
        return this.tab_list(Meta.TabList.NORMAL_ALL, workspace);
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
        for (const window of this.ext.windows.values()) {
            this.disconnect_tilable_window_signals(window);
            window.handle.bind_window_events();
            window.handle.was_tilable = false;
            window.handle.reconsider_tiling(false);
        }
    }

    /** Calls a function once no window is queued to move any more */
    private when_moved(func: () => void) {
        const { ext } = this;
        if (ext.movements.size === 0) {
            func();
            return;
        }

        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            if (ext.movements.size !== 0) return GLib.SOURCE_CONTINUE;

            func();
            ext.timeouts.delete(source);
            return GLib.SOURCE_REMOVE;
        });
        ext.timeouts.add(source);
    }

    /** Runs `react` from the main loop, once it's idle, if the window is still there by then */
    private later(win: Window<mutter.MutterWindow>, react: () => void) {
        this.ext.main_loop.later(() => {
            if (win.handle.actor_exists()) react();
        });
    }

    /** Adds a window that mutter created, once the main loop is idle, if it has an actor by then */
    add_later(meta: Meta.Window) {
        this.ext.main_loop.later(() => {
            const actor = meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) this.on_window_create(meta, actor);
        });
    }

    /** Queues a movement of the window to `rect`, which is carried out once the main loop is idle */
    move_later(window: Window<mutter.MutterWindow>, rect: Rect) {
        this.ext.movements.set(window.entity, rect);
        this.ext.main_loop.later(() => this.move(window));
    }

    /** Carries out the movement queued for the window, if there still is one */
    move(window: Window<mutter.MutterWindow>) {
        const { ext } = this;

        /** Validate that the window's actor still exists. */
        if (!window.handle.actor_exists()) return;

        const movement = ext.movements.get(window.entity);
        if (!movement) return;
        ext.movements.delete(window.entity);

        const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();
        if (!actor) {
            ext.gnome_auto_tiling.gnome_forest?.detach_window(window.entity);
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
    }

    /** Lays the tree out again around a window that the user resized, unless it fills its monitor */
    private on_resized(win: Window<mutter.MutterWindow>) {
        const { ext } = this;
        if (ext.gnome_auto_tiling.gnome_forest && !win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) {
            ext.gnome_auto_tiling.gnome_forest.reflow(win.entity);
        }
    }

    /** Hides the tab bar of a tiled window that went fullscreen, and shows it again when it's back */
    private on_fullscreen(win: Window<mutter.MutterWindow>) {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest?.forest.is_tiled(win.entity)) return;

        const fullscreen = win.handle.meta.is_fullscreen();
        if (!fullscreen) ext.gnome_auto_tiling.gnome_forest.reflow(win.entity);
        if (win.handle.stack !== null)
            ext.gnome_auto_tiling.gnome_forest.forest.stacks.get(win.handle.stack)?.set_visible(!fullscreen);
    }

    connect_tilable_window_signals(win: Window<mutter.MutterWindow>) {
        const debounce_size_event = () => {
            const old = this.size_requests.get(win.handle.meta) ?? 0;
            if (old) {
                GLib.source_remove(old);
            }

            const new_s = GLib.timeout_add(GLib.PRIORITY_LOW, 150, () => {
                this.later(win, () => this.on_resized(win));
                this.size_requests.delete(win.handle.meta);
                return GLib.SOURCE_REMOVE;
            });
            this.size_requests.set(win.handle.meta, new_s);
        };

        this.connect_meta(win, 'workspace-changed', () => {
            this.later(win, () => this.ext.gnome_workspaces.on_window_moved(win));
        });
        this.connect_meta(win, 'notify::main-monitor', () => {
            this.later(win, () => this.ext.gnome_workspaces.on_window_moved(win));
        });

        this.connect_size_signal(win, 'size-changed', debounce_size_event);
        this.connect_size_signal(win, 'position-changed', debounce_size_event);

        this.connect_size_signal(win, 'notify::minimized', () => {
            this.later(win, () => {
                this.ext.gnome_grab.cancel();
                this.on_minimize(win);
            });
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

    get_focused_window(): Window<mutter.MutterWindow> | null {
        const meta = display.get_focus_window() as Meta.Window | null;
        return meta ? this.get_window(meta) : null;
    }

    /** Fetches the window component from the entity associated with the metacity window metadata. */
    get_window(meta: Meta.Window): Window<mutter.MutterWindow> | null {
        const entity = this.window_entity(meta);
        return entity === null ? null : (this.ext.windows.get(entity) ?? null);
    }

    on_destroy(win: WindowId) {
        // Exit tiling adjustment mode on window destroy.
        if (this.ext.gnome_tiling_mode.window !== null && win == this.ext.gnome_tiling_mode.window)
            this.ext.gnome_tiling_mode.exit();

        this.ext.focus_history.forget(win);

        const window = this.ext.windows.get(win);
        if (!window) return;

        const stack = window.handle.stack;

        window.handle.destroying = true;

        // Disconnect all signals on this window
        for (const signal of window.handle.signals) window.handle.meta.disconnect(signal);
        window.handle.signals = [];
        window.handle.tilable_signals = [];

        if (this.ext.gnome_auto_tiling.gnome_forest) {
            const entity = this.ext.gnome_auto_tiling.gnome_forest.forest.fork_of(win);
            if (entity) {
                const fork = entity;
                if (fork?.right && fork.right.is_window(win)) {
                    const entity = fork.right.inner.entities[0]!;

                    this.ext.windows.get(entity)?.handle.request_activate();
                }
            }
        }

        const stack_node = this.ext.gnome_auto_tiling.gnome_forest?.forest.stack_of(win)?.[1].inner;

        if (this.ext.gnome_auto_tiling.gnome_forest) this.ext.gnome_auto_tiling.gnome_forest.detach_window(win);

        // If destroyed window belonged to a stack, ensure that the next window
        // to be focused is also a window in the same stack
        if (this.ext.gnome_auto_tiling.gnome_forest && stack !== null) {
            const stack_object = this.ext.gnome_auto_tiling.gnome_forest.forest.stacks.get(stack);
            const remaining = stack_node?.kind === node.NodeKind.STACK ? (stack_node.entities[0] ?? null) : null;
            const next = this.ext.windows.focus_after_stack_close(
                win,
                stack,
                this.ext.focus_history.current,
                stack_object?.active ?? null,
                remaining,
            );

            if (next !== null) {
                this.ext.focus_history.restart_from(next);
                this.ext.windows.get(next)?.handle.request_activate();
            }
        }

        this.ext.movements.delete(win);
        this.ext.windows.delete(win);
    }

    /** Triggered when a window has been focused */
    on_focused(win: Window<mutter.MutterWindow>) {
        // Track history of focused windows, but do not permit duplicates.
        this.ext.focus_history.focused(win.entity, this.ext.desktop.active_workspace());

        this.size_signals_unblock(win);

        if (this.ext.gnome_exceptions.picking) {
            this.ext.gnome_exceptions.add(win);
        }

        // Update the active tab in the stack.
        if (null !== this.ext.gnome_auto_tiling.gnome_forest && null !== win.handle.stack) {
            this.ext.gnome_auto_tiling.gnome_forest?.forest.stacks.get(win.handle.stack)?.activate(win.entity);
        }

        if (this.ext.gnome_auto_tiling.gnome_forest) {
            for (const other of this.ext.windows.to_unmaximize(win, this.ext.rules)) other.handle.meta.unmaximize();
        }

        this.show_border_on_focused();

        const previous = this.ext.focus_history.previous;
        if (this.ext.gnome_auto_tiling.gnome_forest && win.is_tilable(this.ext.rules) && previous !== null) {
            const prev = this.ext.windows.get(previous);

            if (prev && this.ext.gnome_auto_tiling.gnome_forest.forest.is_tiled(previous)) {
                switch (this.ext.windows.previous_focus(win, prev, prev.handle.actor_exists())) {
                    case 'unmaximize':
                        prev.handle.meta.unmaximize();
                        break;
                    case 'unmaximize_and_restack':
                        prev.handle.meta.unmaximize();
                        if (prev.handle.stack !== null)
                            this.ext.gnome_auto_tiling.gnome_forest.forest.stacks.get(prev.handle.stack)?.restack();
                        break;
                }
            }
        }

        if (this.ext.conf.log_on_focus) {
            let msg =
                `focused Window(${win.entity}) {\n`
                + `  class: "${win.handle.meta.get_wm_class()}",\n`
                + `  monitor: ${win.handle.monitor_id()},\n`
                + `  name: ${win.handle.name()},\n`
                + `  rect: ${geom.fmt(win.handle.rect())},\n`
                + `  workspace: ${win.handle.workspace_id()},\n`
                + `  stack: ${win.handle.stack},\n`;

            if (this.ext.gnome_auto_tiling.gnome_forest) {
                msg += `  fork: (${this.ext.gnome_auto_tiling.gnome_forest.forest.fork_of(win.entity)?.id}),\n`;
            }

            Log.debug(msg + '}');
        }
    }

    /** Remembers where a window was before it was first tiled, to put it back there when it's untiled */
    on_tile_attach(window: WindowId) {
        const w = this.ext.windows.get(window);
        if (w && w.prev_rect === null) {
            w.prev_rect = w.handle.meta.get_frame_rect();
        }
    }

    on_tile_detach(win: WindowId) {
        if (!this.ext.settings.get_untile_reset_windows()) return;
        const window = this.ext.windows.get(win);
        if (window?.prev_rect && !window.ignore_detach) {
            this.move_later(window, window.prev_rect);
            window.prev_rect = null;
        }
    }

    show_border_on_focused() {
        const focus = this.get_focused_window();
        for (const win of this.ext.windows.values()) {
            if (win != focus) win.handle.hide_border();
        }
        if (focus) focus.handle.show_border();
    }

    hide_all_borders() {
        for (const win of this.ext.windows.values()) {
            win.handle.hide_border();
        }
    }

    maximized_on_active_display(): boolean {
        const aws = here(this.ext.desktop);
        for (const window of this.ext.windows.values()) {
            if (!window.handle.actor_exists()) continue;

            const wws = place_of(window.handle);
            if (aws[0] === wws[0] && aws[1] === wws[1]) {
                if (window.handle.is_maximized()) return true;
            }
        }

        return false;
    }

    /** Handle window maximization notifications */
    on_maximize(win: Window<mutter.MutterWindow>) {
        if (win.handle.is_maximized()) {
            // Raise maximized to top so stacks won't appear over them.
            const actor = win.handle.meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) global.window_group.set_child_above_sibling(actor, null);

            this.on_monitor_changed(win, () => {
                win.ignore_detach = true;
                this.ext.gnome_auto_tiling.gnome_forest?.detach_window(win.entity);
            });
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.ext.main_loop.later(() => {
                if (this.ext.gnome_auto_tiling.gnome_forest) {
                    const fork_ent = this.ext.gnome_auto_tiling.gnome_forest.forest.fork_of(win.entity);
                    if (fork_ent) {
                        const fork = fork_ent;
                        if (fork) this.ext.gnome_auto_tiling.gnome_forest.tile(fork, fork.area);
                    }
                }
            });
        }
    }

    /** Handle window minimization notifications */
    on_minimize(win: Window<mutter.MutterWindow>) {
        if (this.get_focused_window() == win && this.ext.settings.get_active_hint()) {
            if (win.handle.meta.minimized) {
                win.handle.hide_border();
            } else {
                this.show_border_on_focused();
            }
        }

        if (this.ext.gnome_auto_tiling.gnome_forest) {
            if (win.handle.meta.minimized) {
                const attached = this.ext.gnome_auto_tiling.gnome_forest.forest.fork_of(win.entity);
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
                this.ext.gnome_auto_tiling.gnome_forest.detach_window(win.entity);
            } else if (!win.floating) {
                if (win.handle.was_attached_to) {
                    const [entity, attachment] = win.handle.was_attached_to;
                    delete win.handle.was_attached_to;

                    const gnome_forest = this.ext.gnome_auto_tiling.gnome_forest;

                    // The fork may have left the tree while the window was minimized
                    const fork = entity;
                    if (!fork.detached) {
                        if (typeof attachment === 'boolean') {
                            gnome_forest.forest.attach_fork(fork, win.entity, attachment);
                            gnome_forest.tile(fork, fork.area);
                            return;
                        } else {
                            const stack = gnome_forest.forest.stacks.get(attachment);
                            if (stack) {
                                const stack_info = gnome_forest.forest.stack_of(stack.active);
                                if (stack_info) {
                                    const stack_node: node.NodeStack = stack_info[1].inner;

                                    gnome_forest.forest.on_attach(win.entity);
                                    node.stack_insert(this.ext.tab_bars, stack_node, win.entity, true);
                                    stack.activate(win.entity);
                                    gnome_forest.tile(fork, fork.area);
                                    return;
                                }
                            }
                        }
                    }
                }

                this.ext.gnome_auto_tiling.gnome_forest.auto_tile(win, false);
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
        const [expected_monitor, expected_workspace] = placement(
            this.ext.gnome_auto_tiling.gnome_forest?.forest.fork_of(win.entity) ?? null,
            win.handle,
        );

        if (expected_monitor != actual_monitor || actual_workspace != expected_workspace) {
            func(expected_monitor, actual_monitor, actual_workspace);
        }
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

    size_signals_block(win: Window<mutter.MutterWindow>) {
        win.blocked = true;
    }

    size_signals_unblock(win: Window<mutter.MutterWindow>) {
        win.blocked = false;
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

    /** Fetches the window entity which is associated with the metacity window metadata. */
    window_entity(meta: Meta.Window): WindowId | null {
        const entity = meta.get_stable_sequence();
        if (this.ext.windows.has(entity)) return entity;

        // If not found, create a new entity with a MutterWindow component.
        const actor = meta.get_compositor_private<Meta.WindowActor | null>();
        if (!actor) return null;

        if (!Windows.admits(mutter.window_kind(meta))) return null;

        const window_app = mutter.window_tracker.get_window_app(meta) as Shell.App | null;
        if (!window_app) return null;

        const win = new Window(new mutter.MutterWindow(entity, meta, window_app, this.ext));
        this.ext.windows.add(win);

        const grab_focus = () => {
            this.when_moved(() => {
                const window = this.ext.windows.get(entity);
                if (window) this.ext.main_loop.later(() => window.handle.request_activate(false));
            });
        };

        if (this.ext.gnome_auto_tiling.gnome_forest && !win.handle.meta.minimized && win.is_tilable(this.ext.rules)) {
            const id = actor.connect('first-frame', () => {
                this.ext.gnome_auto_tiling.gnome_forest?.auto_tile(win, this.ext.init);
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
        for (const window of this.ext.windows.values()) {
            if (
                !window.handle.actor_exists()
                || window.handle.monitor_id() != monitor
                || window.handle.workspace_id() != workspace
            )
                continue;
            if (window.is_tilable(this.ext.rules) && window.handle.rect().contains_rect(cursor)) yield window;
        }
    }
}
