import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { LayoutSizes } from '../core/layout_sizes.js';
import type { TabBars } from '../core/node.js';
import type { TilingMode } from '../core/tiling_mode.js';
import type { TilingRules } from '../core/window.js';
import type { Windows } from '../core/windows.js';
import type { Keybindings } from '../keybindings.js';
import type { GnomeAutoTiling } from './gnome_auto_tiling.js';
import type { GnomeFocus } from './gnome_focus.js';
import type { GnomeLayout } from './gnome_layout.js';
import type { GnomeOverlay } from './gnome_overlay.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MainLoop } from './main_loop.js';
import type { MutterDesktop } from './mutter_desktop.js';
import type { MutterWindow } from './mutter_window.js';

import { place_of, placement } from '../core/desktop.js';
import { copy_rect, type Rect, rects_equal } from '../core/geom.js';
import { grid_cell, grid_change, nearest_monitor, resize_step, resize_steps, window_or_monitor } from '../core/grid.js';
import { calculate } from '../core/movement.js';
import * as Node from '../core/node.js';
import { Direction, keyboard_move } from '../core/placement.js';
import { Window } from '../core/window.js';
import * as exec from '../executor.js';
import * as Lib from '../lib.js';
import { Log } from '../log.js';
import * as mutter from './mutter_window.js';
const { monitorID } = Lib;

/**
 * The keyboard's tiling mode: an overlay shows where the focused window goes, which the user moves,
 * resizes and swaps on the grid or in the tree, and accepts or rejects. What moves where, the Forest,
 * placement and core/grid.ts decide, and this carries it out.
 */
export class GnomeTilingMode {
    private mode_bindings;

    moving: boolean = false;

    private swap_window: WindowId | null = null;

    queue: exec.ChannelExecutor<() => void> = new exec.ChannelExecutor();

    /** The windows that are snapped to the grid */
    readonly snapped = new Set<WindowId>();

    constructor(
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<MutterWindow>,
        private readonly sizes: LayoutSizes,
        private readonly tiling_mode: TilingMode,
        private readonly overlay: GnomeOverlay,
        private readonly tab_bars: TabBars,
        private readonly keybindings: Keybindings,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
        private readonly gnome_focus: GnomeFocus,
    ) {
        this.mode_bindings = {
            'management-orientation': () => this.toggle_orientation(),
            'tile-move-left': () => this.move_left(),
            'tile-move-down': () => this.move_down(),
            'tile-move-up': () => this.move_up(),
            'tile-move-right': () => this.move_right(),
            'tile-resize-left': () => this.resize(Direction.Left),
            'tile-resize-down': () => this.resize(Direction.Down),
            'tile-resize-up': () => this.resize(Direction.Up),
            'tile-resize-right': () => this.resize(Direction.Right),
            'tile-swap-left': () => this.swap_left(),
            'tile-swap-down': () => this.swap_down(),
            'tile-swap-up': () => this.swap_up(),
            'tile-swap-right': () => this.swap_right(),
            'tile-accept': () => this.accept(),
            'tile-reject': () => this.exit(),
            'toggle-stacking': () => this.toggle_stacking(),
        };
    }

    /** Where a keyboard move of the focused window goes, as {@link window_or_monitor} says */
    private window_or_monitor(toward: Direction): () => Window<mutter.MutterWindow> | MonitorID | null {
        return () => {
            let next_window = this.gnome_focus.toward(toward);
            next_window = next_window && next_window.handle.actor_exists() ? next_window : null;

            const focus = this.gnome_windows.get_focused_window();
            if (!focus) return next_window;

            const next_monitor = focus.handle.actor_exists() ? nearest_monitor_of(focus, toward) : null;
            return window_or_monitor(
                next_window && {
                    window: next_window,
                    monitor: next_window.handle.monitor_id(),
                    rect: next_window.handle.rect(),
                },
                focus.handle.monitor_id(),
                next_monitor,
            );
        };
    }

    /** Leaves the tiling mode when the window being tiled goes */
    listen() {
        this.gnome_windows.events.on('destroyed', window => {
            if (this.tiling_mode.window === window.entity) this.exit();
        });
    }

    toggle_orientation() {
        const window = this.gnome_windows.get_focused_window();
        if (window && this.gnome_auto_tiling.gnome_forest) {
            this.gnome_auto_tiling.gnome_forest.toggle_orientation(window);
            this.main_loop.later(() => window.handle.request_activate(true));
        }
    }

    toggle_stacking() {
        this.gnome_auto_tiling.gnome_forest?.toggle_stacking();
        const win = this.gnome_windows.get_focused_window();
        if (win) this.overlay_watch(win);
    }

    /** The grid cell on a monitor, while the overlay shows where the window goes */
    rect(monitor: Rect): Rect | null {
        if (!this.overlay.visible) return null;

        return grid_cell(monitor, this.sizes.column_size, this.sizes.row_size);
    }

    /** Moves and resizes the overlay by whole cells of the grid, as {@link grid_change} allows */
    change(cell: Rect, dx: number, dy: number, dw: number, dh: number): GnomeTilingMode {
        const changed = grid_change(this.overlay.area(), cell, [dx, dy, dw, dh], work_areas());
        if (changed) this.overlay.place(changed);

        return this;
    }

    move(
        window: WindowId | null,
        x: number,
        y: number,
        w: number,
        h: number,
        direction: Direction,
        focus: () => Window<mutter.MutterWindow> | MonitorID | null,
    ) {
        if (window === null) return;
        const win = this.windows.get(window);
        if (!win) return;

        const place_pointer = () => {
            this.main_loop.later(() => win.handle.request_activate(true));
        };

        if (this.gnome_auto_tiling.gnome_forest && win.is_tilable(this.rules)) {
            if (this.queue.length === 2) return;
            this.queue.send(() => {
                const focused = this.gnome_windows.get_focused_window();
                if (focused) {
                    // The window that the focused window is being moved onto
                    const move_to = focus();

                    this.moving = true;

                    if (this.gnome_auto_tiling.gnome_forest) {
                        const s = this.gnome_auto_tiling.gnome_forest.forest.stack_of(focused.entity);
                        if (s) {
                            this.gnome_auto_tiling.gnome_forest.move_from_stack(s, focused, direction);
                            this.moving = false;
                            place_pointer();
                            return;
                        }
                    }

                    if (move_to !== null) this.move_auto(focused, move_to, direction === Direction.Left);
                    this.moving = false;
                    place_pointer();
                }
            });
        } else {
            this.swap_window = null;
            this.rect_by_active_area((_monitor, rect) => {
                this.change(rect, x, y, w, h).change(rect, 0, 0, 0, 0);
            });
        }
    }

    /** Resizes the tiled window by the steps of {@link resize_steps}, within its tree's area */
    private resize_by(steps: [Rect, Rect]) {
        const gnome_forest = this.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest || this.tiling_mode.window === null) return;

        const fork = gnome_forest.forest.fork_of(this.tiling_mode.window);
        const window = this.windows.get(this.tiling_mode.window);
        if (!fork || !window) return;

        const tree = gnome_forest.forest.find_toplevel(place_of(window.handle));
        if (!tree) return;

        // The frame before the last resize
        let last: Rect = copy_rect(window.handle.rect());
        let rect = last;

        for (const step of steps) {
            rect = resize_step(rect, step, tree.area);
            if (rects_equal(rect, last)) continue;

            this.gnome_layout.resize(gnome_forest.forest, fork, this.tiling_mode.window, calculate(last, rect), rect);
            last = copy_rect(rect);
        }

        this.gnome_layout.arrange(gnome_forest.forest);

        this.main_loop.later(() => this.overlay.place(window.handle.rect()));
    }

    /** Leaves the tiling mode, and hides the overlay, also of a grab */
    exit_modes() {
        this.exit();
        this.overlay.hide();
    }

    overlay_watch(window: Window<mutter.MutterWindow>) {
        this.main_loop.later(() => {
            this.overlay.place(window.handle.rect());
            window.handle.request_activate(false);
        });
    }

    rect_by_active_area(callback: (monitor: Rect, area: Rect) => void) {
        if (this.tiling_mode.window !== null) {
            const window = this.windows.get(this.tiling_mode.window);
            if (window) {
                const monitor = this.desktop.work_area(
                    placement(
                        this.gnome_auto_tiling.gnome_forest?.forest.fork_of(window.entity) ?? null,
                        window.handle,
                    )[0],
                );
                const rect = this.rect(monitor);

                if (rect) {
                    callback(monitor, rect);
                }
            }
        }
    }

    resize_auto(direction: Direction) {
        this.resize_by(resize_steps(direction));
    }

    /** Moves the focused window onto another window or a monitor, as {@link keyboard_move} says */
    move_auto(
        focused: Window<mutter.MutterWindow>,
        move_to: Window<mutter.MutterWindow> | MonitorID,
        stack_from_left: boolean = true,
    ) {
        const gnome_forest = this.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) {
            this.overlay.place(focused.handle.rect());
            return;
        }

        const target = move_to instanceof Window ? move_to : null;
        const monitor = move_to instanceof Window ? null : move_to;
        const sibling = target ? gnome_forest.forest.siblings(focused.entity, target.entity) : null;
        if (sibling && !sibling.right) {
            Log.error('move_auto: detected as sibling, but fork lacks right branch');
            return;
        }

        const stack = target ? gnome_forest.forest.stack_of(target.entity) : null;
        const move = keyboard_move({
            onto_monitor: monitor !== null,
            target_stacked: stack !== null,
            sibling_fork: sibling && { left_stacked: sibling.left.is_leaf() && sibling.left.inner.tabbed },
        });

        switch (move.kind) {
            case 'monitor':
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                gnome_forest.attach_to_workspace(focused, [monitor!, this.desktop.active_workspace()]);
                break;
            case 'into_stack': {
                const [stack_fork, branch] = stack!;
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                this.gnome_layout.update_stack(gnome_forest.forest, branch.inner);
                gnome_forest.tile(stack_fork, stack_fork.area);
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                gnome_forest.attach_to_window(target!, focused, { auto: 0 }, stack_from_left);
                break;
            }
            case 'swap_sibling':
                sibling!.swap_branches();
                gnome_forest.tile(sibling!, sibling!.area);
                break;
            case 'leave_left_stack':
                if (sibling!.left.is_leaf()) Node.stack_remove(this.tab_bars, sibling!.left.inner, focused.entity);
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                gnome_forest.attach_to_window(target!, focused, { src: focused.handle.meta.get_frame_rect() }, false);
                break;
            case 'beside':
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                gnome_forest.attach_to_window(target!, focused, { src: focused.handle.meta.get_frame_rect() }, false);
                break;
        }

        this.overlay_watch(focused);
    }

    move_left(window?: WindowId) {
        this.move(
            window ?? this.tiling_mode.window,
            -1,
            0,
            0,
            0,
            Direction.Left,
            this.window_or_monitor(Direction.Left),
        );
    }

    move_down(window?: WindowId) {
        this.move(
            window ?? this.tiling_mode.window,
            0,
            1,
            0,
            0,
            Direction.Down,
            this.window_or_monitor(Direction.Down),
        );
    }

    move_up(window?: WindowId) {
        this.move(window ?? this.tiling_mode.window, 0, -1, 0, 0, Direction.Up, this.window_or_monitor(Direction.Up));
    }

    move_right(window?: WindowId) {
        this.move(
            window ?? this.tiling_mode.window,
            1,
            0,
            0,
            0,
            Direction.Right,
            this.window_or_monitor(Direction.Right),
        );
    }

    resize(direction: Direction) {
        if (this.tiling_mode.window === null) return;
        this.tiling_mode.resizing = true;

        if (this.gnome_auto_tiling.gnome_forest && !this.windows.get(this.tiling_mode.window)?.floating) {
            this.resize_auto(direction);
        } else {
            let array: [number, number, number, number];
            switch (direction) {
                case Direction.Down:
                    array = [0, 0, 0, 1];
                    break;
                case Direction.Left:
                    array = [0, 0, -1, 0];
                    break;
                case Direction.Up:
                    array = [0, 0, 0, -1];
                    break;
                default:
                    array = [0, 0, 1, 0];
            }

            const [x, y, w, h] = array;

            this.swap_window = null;
            this.rect_by_active_area((_monitor, rect) => {
                this.change(rect, x, y, w, h).change(rect, 0, 0, 0, 0);
            });
        }

        this.tiling_mode.resizing = false;
    }

    swap(selector: Window<mutter.MutterWindow> | null) {
        if (selector) {
            this.overlay.place(selector.handle.rect());
            this.swap_window = selector.entity;
        }
    }

    swap_left() {
        if (this.swap_window !== null) {
            const window = this.windows.get(this.swap_window);
            if (window) this.swap(this.gnome_focus.toward(Direction.Left, window));
        } else {
            this.swap(this.gnome_focus.toward(Direction.Left, null));
        }
    }

    swap_down() {
        if (this.swap_window !== null) {
            const window = this.windows.get(this.swap_window);
            if (window) this.swap(this.gnome_focus.toward(Direction.Down, window));
        } else {
            this.swap(this.gnome_focus.toward(Direction.Down, null));
        }
    }

    swap_up() {
        if (this.swap_window !== null) {
            const window = this.windows.get(this.swap_window);
            if (window) this.swap(this.gnome_focus.toward(Direction.Up, window));
        } else {
            this.swap(this.gnome_focus.toward(Direction.Up, null));
        }
    }

    swap_right() {
        if (this.swap_window !== null) {
            const window = this.windows.get(this.swap_window);
            if (window) this.swap(this.gnome_focus.toward(Direction.Right, window));
        } else {
            this.swap(this.gnome_focus.toward(Direction.Right, null));
        }
    }

    enter() {
        if (this.tiling_mode.window === null) {
            const win = this.gnome_windows.get_focused_window();
            if (!win) return;

            this.tiling_mode.window = win.entity;

            if (win.handle.is_maximized()) {
                win.handle.meta.unmaximize();
            }

            // Set overlay to match window
            this.overlay.place(win.handle.rect());
            this.overlay.show();

            if (!this.gnome_auto_tiling.gnome_forest || win.floating) {
                // Make sure overlay is valid
                this.rect_by_active_area((_monitor, rect) => {
                    this.change(rect, 0, 0, 0, 0);
                });
            }

            this.keybindings.disable(this.keybindings.window_focus).enable(this.mode_bindings);
        }
    }

    accept() {
        if (this.tiling_mode.window !== null) {
            const meta = this.windows.get(this.tiling_mode.window);
            if (meta) {
                let tree_swapped = false;

                if (this.swap_window !== null) {
                    const meta_swap = this.windows.get(this.swap_window);
                    if (meta_swap) {
                        if (this.gnome_auto_tiling.gnome_forest) {
                            tree_swapped = true;
                            this.gnome_auto_tiling.gnome_forest.attach_swap(this.swap_window, this.tiling_mode.window);
                        } else {
                            this.gnome_windows.size_signals_block(meta_swap);

                            meta_swap.handle.move(meta.handle.rect(), () => {
                                this.gnome_windows.size_signals_unblock(meta_swap);
                            });
                        }

                        this.main_loop.later(() => meta.handle.request_activate(true));
                    }
                }

                if (!tree_swapped) {
                    this.gnome_windows.size_signals_block(meta);
                    const movement = new Mtk.Rectangle(this.overlay.area());
                    meta.handle.move(movement, () => {
                        this.gnome_windows.size_signals_unblock(meta);
                    });
                }
            }
        }

        this.swap_window = null;

        this.exit();
    }

    exit() {
        this.queue.clear();

        if (this.tiling_mode.window !== null) {
            this.tiling_mode.window = null;

            // Disable overlay
            this.overlay.hide();

            // Disable tiling keybindings
            this.keybindings.disable(this.mode_bindings).enable(this.keybindings.window_focus);
        }
    }

    /** Snaps every window that may be tiled to the grid */
    snap_all() {
        for (const window of this.windows.values()) {
            if (window.is_tilable(this.rules)) this.snap(window);
        }
    }

    snap(win: Window<mutter.MutterWindow>) {
        const cell = grid_cell(
            this.desktop.work_area(win.handle.monitor_id()),
            this.sizes.column_size,
            this.sizes.row_size,
        );
        const rect = win.handle.rect();

        win.handle.move(grid_change(rect, cell, [0, 0, 0, 0], work_areas()) ?? rect);

        this.snapped.add(win.entity);
    }
}

/** The work area of every monitor, on the active workspace */
function work_areas(): Array<Rect> {
    const workspace = global.workspace_manager.get_active_workspace();
    return Main.layoutManager.monitors.map((_mon, i: number) => workspace.get_work_area_for_monitor(i));
}

/** The monitor nearest to the window's in a direction, with its work area */
function nearest_monitor_of(win: Window<mutter.MutterWindow>, direction: Direction): [MonitorID, Rect] | null {
    const from = win.handle.monitor_id();
    const others: Array<[MonitorID, Rect]> = [];
    for (let mon = 0; mon < global.display.get_n_monitors(); mon += 1) {
        if (mon !== from) others.push([monitorID(mon), win.handle.meta.get_work_area_for_monitor(mon)]);
    }

    return nearest_monitor(win.handle.meta.get_work_area_for_monitor(from), direction, others);
}
