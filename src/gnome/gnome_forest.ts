import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Forest, MoveBy, MoveByCursor } from '../core/forest.js';
import type { Fork } from '../core/fork.js';
import type { Window } from '../core/window.js';
import type { Ext } from '../extension.js';
import type { MutterWindow } from './mutter_window.js';

import { copy_rect, type Rect } from '../core/geom.js';
import * as node from '../core/node.js';
import { Direction, drop_action, drop_placement, drop_target, swaps } from '../core/placement.js';
import { Result, Err } from '../core/result.js';
import * as WorkspaceEvents from '../core/workspace_events.js';
import { Stack } from '../stack.js';

type TreeState = WorkspaceEvents.TreeState<Fork, WindowId, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<WindowId, Meta.Workspace>;
import { place_of } from '../core/desktop.js';
import { Log } from '../log.js';

/**
 * The GNOME side of auto-tiling: it reads what the Forest's decisions need from GNOME, such as the
 * pointer and the windows' sizes, carries out what the Forest decides when windows are tiled,
 * dropped, swapped or toggled, and lays the trees out on screen. It exists while auto-tiling is on.
 */
export class GnomeForest {
    constructor(
        private readonly ext: Ext,
        readonly forest: Forest<Stack>,
    ) {}

    /** The size of a window, by which the largest window of a tree is found, or null if it may not be tiled */
    private size_of(): (window: WindowId) => number | null {
        return entity => {
            const window = this.ext.windows.get(entity);
            if (!window?.is_tilable(this.ext.rules)) return null;

            const rect = window.handle.rect();
            return rect.width * rect.height;
        };
    }

    /** Swap window associations in the auto-tiler
     *
     * Call this when a window has swapped positions with another, so that we
     * may update the associations in the auto-tiler world.
     */
    attach_swap(a: WindowId, b: WindowId) {
        const swapped = this.forest.swap_windows(a, b);
        if (!swapped) return;

        for (const entity of swapped.windows) this.ext.windows.get(entity)?.handle.show_now();
        for (const fork of swapped.forks) this.tile(fork, fork.area);
    }

    /** Starts a tree of `win` on a monitor and workspace */
    attach_to_monitor(win: Window<MutterWindow>, workspace_id: MonitorWorkspaceID) {
        const fork = this.forest.add_tree(win.entity, workspace_id);
        win.handle.smart_gapped = fork.smart_gapped;

        this.tile(fork, copy_rect(fork.area));
    }

    /** Tiles a window into another */
    attach_to_window(
        attachee: Window<MutterWindow>,
        attacher: Window<MutterWindow>,
        move_by: MoveBy,
        stack_from_left: boolean = true,
    ): boolean {
        const attached = this.forest.attach_window(attachee.entity, attacher.entity, move_by, stack_from_left);

        if (attached) {
            const fork = attached;
            this.tile(fork, copy_rect(fork.area));
            return true;
        }

        return false;
    }

    /** Tiles a window on a monitor and workspace, where {@link Forest.tile_target} says */
    attach_to_workspace(win: Window<MutterWindow>, id: MonitorWorkspaceID) {
        const target = this.forest.tile_target(id, this.size_of());
        const onto = target.onto === null ? undefined : this.ext.windows.get(target.onto);
        if (onto && this.attach_to_window(onto, win, { auto: 0 })) return;

        this.attach_to_monitor(win, target.id);
    }

    /** Automatically tiles a window into the window tree.
     *
     * ## Implementation Notes
     *
     * - First tries to tile onto the focused window
     * - Then tries to tile onto a monitor
     */
    auto_tile(win: Window<MutterWindow>, ignore_focus: boolean = false) {
        const result = this.fetch_mode(win, ignore_focus);
        this.detach_window(win.entity);
        if (!result.ok) {
            Log.debug(`attach to workspace: ${result.why}`);
            this.attach_to_workspace(win, place_of(win.handle));
        } else {
            Log.debug(`attaching to window ${win.entity}`);
            this.attach_to_window(result.value, win, { auto: 0 });
        }
    }

    /** Untiles every window and destroys the tab bars. Call before dropping. */
    destroy() {
        for (const bar of this.forest.release_all()) bar.destroy();

        this.ext.gnome_windows.show_border_on_focused();
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which the Forest works out
     * from where mutter has the trees' windows now. Running it again changes nothing.
     */
    handle_workspace_changes() {
        this.forest.settle(this.workspace_snapshot(), entity => {
            const window = this.ext.windows.get(entity);
            if (window) this.retile_on_its_workspace(window);
        });
    }

    /**
     * Where every tree is, and where mutter has each of its windows. Windows on all workspaces are
     * left out, as mutter says they're on whichever is active.
     */
    private workspace_snapshot(): Array<TreeState> {
        const manager = global.workspace_manager;
        const indices = new Map<object, number>();
        for (let idx = 0; idx < manager.get_n_workspaces(); idx += 1) {
            const workspace = manager.get_workspace_by_index(idx);
            if (workspace) indices.set(workspace, idx);
        }

        const trees: Array<TreeState> = [];
        for (const fork of this.forest.toplevels()) {
            const windows: Array<WindowState> = [];
            for (const branch of this.forest.iter(fork)) {
                if (!branch.is_leaf()) continue;

                for (const entity of branch.inner.entities) {
                    const window = this.ext.windows.get(entity);
                    if (!window?.handle.actor_exists() || window.handle.meta.is_on_all_workspaces()) continue;

                    const workspace = window.handle.meta.get_workspace();
                    windows.push({ window: entity, workspace, index: indices.get(workspace) ?? -1 });
                }
            }

            trees.push({ fork, index: indices.get(fork.root.workspace) ?? -1, windows });
        }

        return trees;
    }

    /** Takes a window out of its tree, and tiles it on the workspace where mutter has it now */
    private retile_on_its_workspace(window: Window<MutterWindow>) {
        if (window.is_tilable(this.ext.rules)) {
            window.ignore_detach = true;
            this.detach_window(window.entity);
            this.attach_to_workspace(window, place_of(window.handle));
        } else {
            this.detach_window(window.entity);
        }
    }

    /** Detaches the window from a tiling branch, if it is attached to one. */
    detach_window(win: WindowId) {
        const stack = this.forest.stack_of(win)?.[1].inner;

        const prev_fork = this.forest.fork_of(win);
        if (prev_fork) {
            const reflow_fork = this.forest.detach(prev_fork, win);

            if (reflow_fork) this.tile(reflow_fork, reflow_fork.area);

            const window = this.ext.windows.get(win);
            if (window) window.ignore_detach = false;
        }

        if (stack) this.dissolve_single_stack(stack);
    }

    /** Takes the tabs from a stack once only one window is left in it, leaving a plain window */
    dissolve_single_stack(stack: node.NodeStack) {
        if (!this.ext.settings.get_dissolve_single_window_stacks()) return;
        if (!stack.tabbed || stack.entities.length !== 1) return;

        const entity = stack.entities[0]!;
        const fork = this.forest.fork_of(entity);
        const window = this.ext.windows.get(entity);
        if (fork && window) this.unstack(fork, window);
    }

    /** The largest window on a monitor and workspace, if any is tiled there */
    largest_on_workspace(monitor: MonitorID, workspace: WorkspaceID): Window<MutterWindow> | null {
        const tree = this.forest.find_toplevel([monitor, workspace]);
        const largest = tree ? this.forest.largest(tree, this.size_of()) : null;
        return largest === null ? null : (this.ext.windows.get(largest) ?? null);
    }

    /** Performed when a window that has been dropped is destined to be tiled
     *
     * ## Implementation Notes
     *
     * - If the window is dropped onto a window, tile onto it
     * - If no window is present, tile onto the monitor
     */
    on_drop(win: Window<MutterWindow>, via_overview: boolean = false) {
        const [cursor, monitor] = this.ext.desktop.pointer();
        const workspace = this.ext.desktop.active_workspace();

        let under_pointer: Window<MutterWindow> | null = null;
        for (const found of this.ext.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && this.forest.is_tiled(found.entity)) {
                under_pointer = found;
                break;
            }
        }

        const sibling = this.forest.sibling_of(win.entity);
        const { target, retile } = drop_target({
            via_overview: via_overview && !win.handle.rect().contains_rect(cursor),
            tiled: this.forest.is_tiled(win.entity),
            under_pointer,
            sibling: sibling === null ? null : (this.ext.windows.get(sibling) ?? null),
            windowless: this.largest_on_workspace(monitor, workspace) === null,
        });

        const fork = this.forest.fork_of(win.entity);
        if (retile && fork) this.tile(fork, fork.area);

        switch (target.kind) {
            case 'none':
                return;
            case 'new_tree':
                this.detach_window(win.entity);
                this.attach_to_monitor(win, [monitor, workspace]);
                return;
            case 'onto':
                this.place_or_stack(win, target.window, cursor);
                return;
            case 'workspace': {
                this.detach_window(win.entity);
                const onto = this.largest_on_workspace(monitor, workspace);
                if (onto) {
                    this.attach_to_window(onto, win, { auto: 0 });
                } else {
                    this.attach_to_monitor(win, [monitor, workspace]);
                }
                return;
            }
        }
    }

    /** Puts a window that was dropped onto `attach_to` where the drop says, beside it or in a stack */
    place_or_stack(win: Window<MutterWindow>, attach_to: Window<MutterWindow>, cursor: Mtk.Rectangle): boolean {
        const fork = this.forest.fork_of(attach_to.entity);
        if (!fork) return true;

        const sibling = this.forest.siblings(win.entity, attach_to.entity) !== null;

        // Beside its sibling, a window that isn't stacked takes a side of their fork
        const area: Rect = win.handle.stack === null && sibling ? fork.area : attach_to.handle.meta.get_frame_rect();
        const placement = drop_placement(area, [cursor.x, cursor.y], this.ext.settings.get_stacking_with_mouse());
        const stack = this.forest.stack_of(attach_to.entity);

        const action = drop_action({
            placement,
            target_stacked: stack !== null,
            target_in_stack: attach_to.handle.stack !== null,
            same_stack: win.handle.stack !== null && win.handle.stack === attach_to.handle.stack,
            in_stack: win.handle.stack !== null,
            sibling,
            lone_tree: fork.is_toplevel && fork.right === null,
        });

        const turn = (placement: MoveByCursor, direction: Direction) => {
            fork.set_orientation(placement.orientation);
            if (swaps(fork.left.is_window(win.entity), direction)) fork.swap_branches();
            this.tile(fork, fork.area);
        };

        switch (action.kind) {
            case 'move_from_stack':
                if (stack) this.ext.gnome_tiling_mode.move_from_stack(stack, win, action.direction, true);
                return true;
            case 'move_alongside_stack':
                if (stack) this.ext.gnome_tiling_mode.move_alongside_stack(stack, win, action.direction);
                return true;
            case 'swap':
                turn(action.placement, action.direction);
                return true;
            case 'attach_and_swap':
                this.detach_window(win.entity);
                this.attach_to_window(attach_to, win, action.placement);
                turn(action.placement, action.direction);
                return true;
            case 'retile':
                this.tile(fork, fork.area);
                return true;
            case 'stack':
                if (attach_to.handle.stack === null) this.create_stack(attach_to);
                this.detach_window(win.entity);
                return this.attach_to_window(attach_to, win, { auto: 0 });
            case 'attach':
                this.detach_window(win.entity);
                return this.attach_to_window(attach_to, win, action.placement);
        }
    }

    /** Schedules a fork to be reflowed */
    reflow(win: WindowId) {
        const fork_entity = this.forest.fork_of(win);
        if (!fork_entity) return;

        this.ext.main_loop.later(() => {
            const fork = fork_entity;
            if (fork) this.tile(fork, fork.area);
        });
    }

    tile(fork: Fork, area: Rect) {
        this.ext.gnome_layout.tile(this.forest, fork, area);
    }

    toggle_floating() {
        const focused = this.ext.gnome_windows.get_focused_window();
        if (!focused) return;

        if (focused.toggle_floating(focused.handle.was_tilable) === 'untile') {
            this.detach_window(focused.entity);
        } else {
            this.auto_tile(focused, false);
        }
        focused.handle.reconsider_tiling();

        this.ext.main_loop.later(() => focused.handle.request_activate(true));
    }

    toggle_orientation(window: Window<MutterWindow>) {
        const result = this.forest.toggle_orientation(
            this.ext.gnome_layout.layout(this.forest),
            window.entity,
            window.handle.is_maximized(),
        );
        if (!result.ok) {
            Log.warn(`toggle_orientation: ${result.why}`);
            return;
        }

        this.ext.gnome_layout.arrange(this.forest);
    }

    toggle_stacking(window?: Window<MutterWindow>) {
        const focused = window ?? this.ext.gnome_windows.get_focused_window();
        if (!focused) return;

        // Disable floating if floating is enabled
        if (focused.floating) {
            focused.floating = false;
            this.auto_tile(focused, false);
        }

        const fork_entity = this.forest.fork_of(focused.entity);

        if (fork_entity) {
            const fork = fork_entity;
            if (fork) {
                this.unstack(fork, focused, true);
            }
        }
    }

    unstack(fork: Fork, win: Window<MutterWindow>, toggled: boolean = false) {
        this.forest.unstack(
            this.ext.gnome_layout.layout(this.forest),
            fork,
            win.entity,
            toggled,
            leaf => new Stack(this.ext, leaf),
        );
        this.tile(fork, fork.area);
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(window: Window<MutterWindow>) {
        this.forest.create_stack(
            this.ext.gnome_layout.layout(this.forest),
            window.entity,
            leaf => new Stack(this.ext, leaf),
        );
    }

    /** Draws a stack again from the tree, and places its tab bar if it has been measured */
    update_stack(stack: node.NodeStack) {
        const container = this.forest.view_of(stack);
        if (!container) return;

        // Only what differs from the last time is changed, so a retile leaves the windows as they are
        container.sync();
        if (stack.rect) container.update_positions(stack.rect);
    }

    private fetch_mode(win: Window<MutterWindow>, ignore_focus: boolean = false): Result<Window<MutterWindow>, string> {
        if (ignore_focus) return Err('ignoring focus');

        return this.ext.windows.attach_target(win, this.ext.focus_history, this.ext.rules, window =>
            this.forest.is_tiled(window),
        );
    }
}
