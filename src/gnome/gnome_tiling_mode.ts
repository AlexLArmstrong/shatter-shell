import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { NodeStack } from '../core/node.js';
import type { Ext } from '../extension.js';

import { place_of, placement } from '../core/desktop.js';
import { Fork } from '../core/fork.js';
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
    private keybindings;

    window: WindowId | null = null;

    moving: boolean = false;
    resizing_window: boolean = false;

    private swap_window: WindowId | null = null;

    queue: exec.ChannelExecutor<() => void> = new exec.ChannelExecutor();

    constructor(private readonly ext: Ext) {
        this.keybindings = {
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

    /** Leaves the tiling mode when the window being tiled goes */
    listen() {
        this.ext.gnome_windows.events.on('destroyed', window => {
            if (this.window === window.entity) this.exit();
        });
    }

    toggle_orientation() {
        const window = this.ext.gnome_windows.get_focused_window();
        if (window && this.ext.gnome_auto_tiling.gnome_forest) {
            this.ext.gnome_auto_tiling.gnome_forest.toggle_orientation(window);
            this.ext.main_loop.later(() => window.handle.request_activate(true));
        }
    }

    toggle_stacking() {
        this.ext.gnome_auto_tiling.gnome_forest?.toggle_stacking();
        const win = this.ext.gnome_windows.get_focused_window();
        if (win) this.overlay_watch(win);
    }

    /** The grid cell on a monitor, while the overlay shows where the window goes */
    rect(monitor: Rect): Rect | null {
        if (!this.ext.overlay.visible) return null;

        return grid_cell(monitor, this.ext.sizes.column_size, this.ext.sizes.row_size);
    }

    /** Moves and resizes the overlay by whole cells of the grid, as {@link grid_change} allows */
    change(cell: Rect, dx: number, dy: number, dw: number, dh: number): GnomeTilingMode {
        const changed = grid_change(this.ext.overlay.area(), cell, [dx, dy, dw, dh], work_areas());
        if (changed) this.ext.overlay.place(changed);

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
        const win = this.ext.windows.get(window);
        if (!win) return;

        const place_pointer = () => {
            this.ext.main_loop.later(() => win.handle.request_activate(true));
        };

        if (this.ext.gnome_auto_tiling.gnome_forest && win.is_tilable(this.ext.rules)) {
            if (this.queue.length === 2) return;
            this.queue.send(() => {
                const focused = this.ext.gnome_windows.get_focused_window();
                if (focused) {
                    // The window that the focused window is being moved onto
                    const move_to = focus();

                    this.moving = true;

                    if (this.ext.gnome_auto_tiling.gnome_forest) {
                        const s = this.ext.gnome_auto_tiling.gnome_forest.forest.stack_of(focused.entity);
                        if (s) {
                            this.move_from_stack(s, focused, direction);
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

    /** Moves the focused window out of a stack, beside it on the side of `direction` */
    move_alongside_stack(
        [fork, branch, is_left]: [Fork, Node.Node<NodeStack>, boolean],
        focused: Window<mutter.MutterWindow>,
        direction: Direction,
    ) {
        const gnome_forest = this.ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) return;

        gnome_forest.forest.unsmart(fork);
        Node.stack_remove(this.ext.tab_bars, branch.inner, focused.entity);
        gnome_forest.forest.put_beside_stack(fork, is_left, focused.entity, direction);

        gnome_forest.tile(fork, fork.area);
        this.overlay_watch(focused);
    }

    /**
     * Moves the focused window of a stack in a direction, as {@link Forest.move_in_stack} does, or takes
     * the tabs away from a stack of one window
     */
    move_from_stack(
        [fork, branch, is_left]: [Fork, Node.Node<NodeStack>, boolean],
        focused: Window<mutter.MutterWindow>,
        direction: Direction,
        force_detach: boolean = false,
    ) {
        const gnome_forest = this.ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) return;

        const leaf = branch.inner;

        if (leaf.entities.length === 1) {
            gnome_forest.toggle_stacking();
            this.overlay_watch(focused);
            return;
        }

        gnome_forest.forest.unsmart(fork);

        if (gnome_forest.forest.move_in_stack(fork, is_left, focused.entity, direction, force_detach)) {
            gnome_forest.tile(fork, fork.area);
            this.overlay_watch(focused);
        }

        if (direction === Direction.Left || direction === Direction.Right) gnome_forest.update_stack(leaf);
        gnome_forest.dissolve_single_stack(leaf);
    }

    /** Resizes the tiled window by the steps of {@link resize_steps}, within its tree's area */
    private resize_by(steps: [Rect, Rect]) {
        const gnome_forest = this.ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest || this.window === null) return;

        const fork = gnome_forest.forest.fork_of(this.window);
        const window = this.ext.windows.get(this.window);
        if (!fork || !window) return;

        const tree = gnome_forest.forest.find_toplevel(place_of(window.handle));
        if (!tree) return;

        // The frame before the last resize
        let last: Rect = copy_rect(window.handle.rect());
        let rect = last;

        for (const step of steps) {
            rect = resize_step(rect, step, tree.area);
            if (rects_equal(rect, last)) continue;

            this.ext.gnome_layout.resize(gnome_forest.forest, fork, this.window, calculate(last, rect), rect);
            last = copy_rect(rect);
        }

        this.ext.gnome_layout.arrange(gnome_forest.forest);

        this.ext.main_loop.later(() => this.ext.overlay.place(window.handle.rect()));
    }

    overlay_watch(window: Window<mutter.MutterWindow>) {
        this.ext.main_loop.later(() => {
            this.ext.overlay.place(window.handle.rect());
            window.handle.request_activate(false);
        });
    }

    rect_by_active_area(callback: (monitor: Rect, area: Rect) => void) {
        if (this.window !== null) {
            const window = this.ext.windows.get(this.window);
            if (window) {
                const monitor = this.ext.desktop.work_area(
                    placement(
                        this.ext.gnome_auto_tiling.gnome_forest?.forest.fork_of(window.entity) ?? null,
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
        const gnome_forest = this.ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) {
            this.ext.overlay.place(focused.handle.rect());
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
                gnome_forest.attach_to_workspace(focused, [monitor!, this.ext.desktop.active_workspace()]);
                break;
            case 'into_stack': {
                const [stack_fork, branch] = stack!;
                focused.ignore_detach = true;
                gnome_forest.detach_window(focused.entity);
                gnome_forest.update_stack(branch.inner);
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
                if (sibling!.left.is_leaf()) Node.stack_remove(this.ext.tab_bars, sibling!.left.inner, focused.entity);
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
        this.move(window ?? this.window, -1, 0, 0, 0, Direction.Left, move_window_or_monitor(this.ext, Direction.Left));
    }

    move_down(window?: WindowId) {
        this.move(window ?? this.window, 0, 1, 0, 0, Direction.Down, move_window_or_monitor(this.ext, Direction.Down));
    }

    move_up(window?: WindowId) {
        this.move(window ?? this.window, 0, -1, 0, 0, Direction.Up, move_window_or_monitor(this.ext, Direction.Up));
    }

    move_right(window?: WindowId) {
        this.move(
            window ?? this.window,
            1,
            0,
            0,
            0,
            Direction.Right,
            move_window_or_monitor(this.ext, Direction.Right),
        );
    }

    resize(direction: Direction) {
        if (this.window === null) return;
        this.resizing_window = true;

        if (this.ext.gnome_auto_tiling.gnome_forest && !this.ext.windows.get(this.window)?.floating) {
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

        this.resizing_window = false;
    }

    swap(selector: Window<mutter.MutterWindow> | null) {
        if (selector) {
            this.ext.overlay.place(selector.handle.rect());
            this.swap_window = selector.entity;
        }
    }

    swap_left() {
        if (this.swap_window !== null) {
            const window = this.ext.windows.get(this.swap_window);
            if (window) this.swap(this.ext.gnome_focus.toward(Direction.Left, window));
        } else {
            this.swap(this.ext.gnome_focus.toward(Direction.Left, null));
        }
    }

    swap_down() {
        if (this.swap_window !== null) {
            const window = this.ext.windows.get(this.swap_window);
            if (window) this.swap(this.ext.gnome_focus.toward(Direction.Down, window));
        } else {
            this.swap(this.ext.gnome_focus.toward(Direction.Down, null));
        }
    }

    swap_up() {
        if (this.swap_window !== null) {
            const window = this.ext.windows.get(this.swap_window);
            if (window) this.swap(this.ext.gnome_focus.toward(Direction.Up, window));
        } else {
            this.swap(this.ext.gnome_focus.toward(Direction.Up, null));
        }
    }

    swap_right() {
        if (this.swap_window !== null) {
            const window = this.ext.windows.get(this.swap_window);
            if (window) this.swap(this.ext.gnome_focus.toward(Direction.Right, window));
        } else {
            this.swap(this.ext.gnome_focus.toward(Direction.Right, null));
        }
    }

    enter() {
        if (this.window === null) {
            const win = this.ext.gnome_windows.get_focused_window();
            if (!win) return;

            this.window = win.entity;

            if (win.handle.is_maximized()) {
                win.handle.meta.unmaximize();
            }

            // Set overlay to match window
            this.ext.overlay.place(win.handle.rect());
            this.ext.overlay.show();

            if (!this.ext.gnome_auto_tiling.gnome_forest || win.floating) {
                // Make sure overlay is valid
                this.rect_by_active_area((_monitor, rect) => {
                    this.change(rect, 0, 0, 0, 0);
                });
            }

            this.ext.keybindings.disable(this.ext.keybindings.window_focus).enable(this.keybindings);
        }
    }

    accept() {
        if (this.window !== null) {
            const meta = this.ext.windows.get(this.window);
            if (meta) {
                let tree_swapped = false;

                if (this.swap_window !== null) {
                    const meta_swap = this.ext.windows.get(this.swap_window);
                    if (meta_swap) {
                        if (this.ext.gnome_auto_tiling.gnome_forest) {
                            tree_swapped = true;
                            this.ext.gnome_auto_tiling.gnome_forest.attach_swap(this.swap_window, this.window);
                        } else {
                            this.ext.gnome_windows.size_signals_block(meta_swap);

                            meta_swap.handle.move(meta.handle.rect(), () => {
                                this.ext.gnome_windows.size_signals_unblock(meta_swap);
                            });
                        }

                        this.ext.main_loop.later(() => meta.handle.request_activate(true));
                    }
                }

                if (!tree_swapped) {
                    this.ext.gnome_windows.size_signals_block(meta);
                    const movement = new Mtk.Rectangle(this.ext.overlay.area());
                    meta.handle.move(movement, () => {
                        this.ext.gnome_windows.size_signals_unblock(meta);
                    });
                }
            }
        }

        this.swap_window = null;

        this.exit();
    }

    exit() {
        this.queue.clear();

        if (this.window !== null) {
            this.window = null;

            // Disable overlay
            this.ext.overlay.hide();

            // Disable tiling keybindings
            this.ext.keybindings.disable(this.keybindings).enable(this.ext.keybindings.window_focus);
        }
    }

    /** Snaps every window that may be tiled to the grid */
    snap_all() {
        for (const window of this.ext.windows.values()) {
            if (window.is_tilable(this.ext.rules)) this.snap(window);
        }
    }

    snap(win: Window<mutter.MutterWindow>) {
        const cell = grid_cell(
            this.ext.desktop.work_area(win.handle.monitor_id()),
            this.ext.sizes.column_size,
            this.ext.sizes.row_size,
        );
        const rect = win.handle.rect();

        win.handle.move(grid_change(rect, cell, [0, 0, 0, 0], work_areas()) ?? rect);

        this.ext.snapped.add(win.entity);
    }
}

/** The work area of every monitor, on the active workspace */
function work_areas(): Array<Rect> {
    const workspace = global.workspace_manager.get_active_workspace();
    return Main.layoutManager.monitors.map((_mon, i: number) => workspace.get_work_area_for_monitor(i));
}

/** Where a keyboard move of the focused window goes, as {@link window_or_monitor} says */
function move_window_or_monitor(ext: Ext, toward: Direction): () => Window<mutter.MutterWindow> | MonitorID | null {
    return () => {
        let next_window = ext.gnome_focus.toward(toward);
        next_window = next_window && next_window.handle.actor_exists() ? next_window : null;

        const focus = ext.gnome_windows.get_focused_window();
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

/** The monitor nearest to the window's in a direction, with its work area */
function nearest_monitor_of(win: Window<mutter.MutterWindow>, direction: Direction): [MonitorID, Rect] | null {
    const from = win.handle.monitor_id();
    const others: Array<[MonitorID, Rect]> = [];
    for (let mon = 0; mon < global.display.get_n_monitors(); mon += 1) {
        if (mon !== from) others.push([monitorID(mon), win.handle.meta.get_work_area_for_monitor(mon)]);
    }

    return nearest_monitor(win.handle.meta.get_work_area_for_monitor(from), direction, others);
}
