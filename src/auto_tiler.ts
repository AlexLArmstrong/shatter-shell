import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Forest, MoveBy, MoveByCursor } from './core/forest.js';
import type { Fork } from './core/fork.js';
import type { Window } from './core/window.js';
import type { Ext } from './extension.js';
import type { MutterWindow } from './gnome/mutter_window.js';

import { copy_rect, type Rect } from './core/geom.js';
import * as node from './core/node.js';
import { Direction, drop_action, drop_placement, drop_target, swaps } from './core/placement.js';
import { Result, Err } from './core/result.js';
import * as WorkspaceEvents from './core/workspace_events.js';
import { Stack } from './stack.js';

type TreeState = WorkspaceEvents.TreeState<Fork, WindowId, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<WindowId, Meta.Workspace>;
import { Log } from './log.js';

export class AutoTiler {
    forest: Forest<Stack>;

    constructor(forest: Forest<Stack>) {
        this.forest = forest;
    }

    /** The size of a window, by which the largest window of a tree is found, or null if it may not be tiled */
    private size_of(ext: Ext): (window: WindowId) => number | null {
        return entity => {
            const window = ext.windows.get(entity);
            if (!window?.is_tilable(ext.rules)) return null;

            const rect = window.handle.rect();
            return rect.width * rect.height;
        };
    }

    /** Swap window associations in the auto-tiler
     *
     * Call this when a window has swapped positions with another, so that we
     * may update the associations in the auto-tiler world.
     */
    attach_swap(ext: Ext, a: WindowId, b: WindowId) {
        const swapped = this.forest.swap_windows(a, b);
        if (!swapped) return;

        for (const entity of swapped.windows) ext.windows.get(entity)?.handle.show_now();
        for (const fork of swapped.forks) this.tile(ext, fork, fork.area);
    }

    /** Starts a tree of `win` on a monitor and workspace */
    attach_to_monitor(ext: Ext, win: Window<MutterWindow>, workspace_id: MonitorWorkspaceID) {
        const fork = this.forest.add_tree(win.entity, workspace_id);
        win.handle.smart_gapped = fork.smart_gapped;

        this.tile(ext, fork, copy_rect(fork.area));
    }

    /** Tiles a window into another */
    attach_to_window(
        ext: Ext,
        attachee: Window<MutterWindow>,
        attacher: Window<MutterWindow>,
        move_by: MoveBy,
        stack_from_left: boolean = true,
    ): boolean {
        const attached = this.forest.attach_window(attachee.entity, attacher.entity, move_by, stack_from_left);

        if (attached) {
            const fork = attached;
            this.tile(ext, fork, copy_rect(fork.area));
            return true;
        }

        return false;
    }

    /** Tiles a window on a monitor and workspace, where {@link Forest.tile_target} says */
    attach_to_workspace(ext: Ext, win: Window<MutterWindow>, id: MonitorWorkspaceID) {
        const target = this.forest.tile_target(id, this.size_of(ext));
        const onto = target.onto === null ? undefined : ext.windows.get(target.onto);
        if (onto && this.attach_to_window(ext, onto, win, { auto: 0 })) return;

        this.attach_to_monitor(ext, win, target.id);
    }

    /** Automatically tiles a window into the window tree.
     *
     * ## Implementation Notes
     *
     * - First tries to tile onto the focused window
     * - Then tries to tile onto a monitor
     */
    auto_tile(ext: Ext, win: Window<MutterWindow>, ignore_focus: boolean = false) {
        const result = this.fetch_mode(ext, win, ignore_focus);
        this.detach_window(ext, win.entity);
        if (!result.ok) {
            Log.debug(`attach to workspace: ${result.why}`);
            this.attach_to_workspace(ext, win, ext.workspace_id(win));
        } else {
            Log.debug(`attaching to window ${win.entity}`);
            this.attach_to_window(ext, result.value, win, { auto: 0 });
        }
    }

    /** Untiles every window and destroys the tab bars. Call before dropping. */
    destroy(ext: Ext) {
        for (const bar of this.forest.release_all()) bar.destroy();

        ext.gnome_windows.show_border_on_focused();
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which the Forest works out
     * from where mutter has the trees' windows now. Running it again changes nothing.
     */
    handle_workspace_changes(ext: Ext) {
        this.forest.settle(this.workspace_snapshot(ext), entity => {
            const window = ext.windows.get(entity);
            if (window) this.retile_on_its_workspace(ext, window);
        });
    }

    /**
     * Where every tree is, and where mutter has each of its windows. Windows on all workspaces are
     * left out, as mutter says they're on whichever is active.
     */
    private workspace_snapshot(ext: Ext): Array<TreeState> {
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
                    const window = ext.windows.get(entity);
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
    private retile_on_its_workspace(ext: Ext, window: Window<MutterWindow>) {
        if (window.is_tilable(ext.rules)) {
            window.ignore_detach = true;
            this.detach_window(ext, window.entity);
            this.attach_to_workspace(ext, window, ext.workspace_id(window));
        } else {
            this.detach_window(ext, window.entity);
        }
    }

    /** Detaches the window from a tiling branch, if it is attached to one. */
    detach_window(ext: Ext, win: WindowId) {
        const stack = this.forest.stack_of(win)?.[1].inner;

        const prev_fork = this.forest.fork_of(win);
        if (prev_fork) {
            const reflow_fork = this.forest.detach(prev_fork, win);

            if (reflow_fork) this.tile(ext, reflow_fork, reflow_fork.area);

            const window = ext.windows.get(win);
            if (window) window.ignore_detach = false;
        }

        if (stack) this.dissolve_single_stack(ext, stack);
    }

    /** Turns a stack back into a plain window once only one window is left in it. */
    dissolve_single_stack(ext: Ext, stack: node.NodeStack) {
        if (!ext.settings.get_dissolve_single_window_stacks()) return;
        if (stack.entities.length !== 1) return;

        const entity = stack.entities[0]!;
        const fork = this.forest.fork_of(entity);
        const window = ext.windows.get(entity);
        if (fork && window) this.unstack(ext, fork, window);
    }

    /** The largest window on a monitor and workspace, if any is tiled there */
    largest_on_workspace(ext: Ext, monitor: MonitorID, workspace: WorkspaceID): Window<MutterWindow> | null {
        const tree = this.forest.find_toplevel([monitor, workspace]);
        const largest = tree ? this.forest.largest(tree, this.size_of(ext)) : null;
        return largest === null ? null : (ext.windows.get(largest) ?? null);
    }

    /** Performed when a window that has been dropped is destined to be tiled
     *
     * ## Implementation Notes
     *
     * - If the window is dropped onto a window, tile onto it
     * - If no window is present, tile onto the monitor
     */
    on_drop(ext: Ext, win: Window<MutterWindow>, via_overview: boolean = false) {
        const [cursor, monitor] = ext.cursor_status();
        const workspace = ext.active_workspace();

        let under_pointer: Window<MutterWindow> | null = null;
        for (const found of ext.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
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
            sibling: sibling === null ? null : (ext.windows.get(sibling) ?? null),
            windowless: this.largest_on_workspace(ext, monitor, workspace) === null,
        });

        const fork = this.forest.fork_of(win.entity);
        if (retile && fork) this.tile(ext, fork, fork.area);

        switch (target.kind) {
            case 'none':
                return;
            case 'new_tree':
                this.detach_window(ext, win.entity);
                this.attach_to_monitor(ext, win, [monitor, workspace]);
                return;
            case 'onto':
                this.place_or_stack(ext, win, target.window, cursor);
                return;
            case 'workspace': {
                this.detach_window(ext, win.entity);
                const onto = this.largest_on_workspace(ext, monitor, workspace);
                if (onto) {
                    this.attach_to_window(ext, onto, win, { auto: 0 });
                } else {
                    this.attach_to_monitor(ext, win, [monitor, workspace]);
                }
                return;
            }
        }
    }

    /** Puts a window that was dropped onto `attach_to` where the drop says, beside it or in a stack */
    place_or_stack(
        ext: Ext,
        win: Window<MutterWindow>,
        attach_to: Window<MutterWindow>,
        cursor: Mtk.Rectangle,
    ): boolean {
        const fork = this.forest.fork_of(attach_to.entity);
        if (!fork) return true;

        const sibling = this.forest.siblings(win.entity, attach_to.entity) !== null;

        // Beside its sibling, a window that isn't stacked takes a side of their fork
        const area: Rect = win.handle.stack === null && sibling ? fork.area : attach_to.handle.meta.get_frame_rect();
        const placement = drop_placement(area, [cursor.x, cursor.y], ext.settings.get_stacking_with_mouse());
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
            this.tile(ext, fork, fork.area);
        };

        switch (action.kind) {
            case 'move_from_stack':
                if (stack) ext.tiler.move_from_stack(ext, stack, win, action.direction, true);
                return true;
            case 'move_alongside_stack':
                if (stack) ext.tiler.move_alongside_stack(ext, stack, win, action.direction);
                return true;
            case 'swap':
                turn(action.placement, action.direction);
                return true;
            case 'attach_and_swap':
                this.detach_window(ext, win.entity);
                this.attach_to_window(ext, attach_to, win, action.placement);
                turn(action.placement, action.direction);
                return true;
            case 'retile':
                this.tile(ext, fork, fork.area);
                return true;
            case 'stack':
                if (attach_to.handle.stack === null) this.create_stack(ext, attach_to);
                this.detach_window(ext, win.entity);
                return this.attach_to_window(ext, attach_to, win, { auto: 0 });
            case 'attach':
                this.detach_window(ext, win.entity);
                return this.attach_to_window(ext, attach_to, win, action.placement);
        }
    }

    /** Schedules a fork to be reflowed */
    reflow(ext: Ext, win: WindowId) {
        const fork_entity = this.forest.fork_of(win);
        if (!fork_entity) return;

        ext.register_fn(() => {
            const fork = fork_entity;
            if (fork) this.tile(ext, fork, fork.area);
        });
    }

    tile(ext: Ext, fork: Fork, area: Rect) {
        ext.gnome_layout.tile(this.forest, fork, area);
    }

    toggle_floating(ext: Ext) {
        const focused = ext.gnome_windows.get_focused_window();
        if (!focused) return;

        if (focused.toggle_floating(focused.handle.was_tilable) === 'untile') {
            this.detach_window(ext, focused.entity);
        } else {
            this.auto_tile(ext, focused, false);
        }
        focused.handle.reconsider_tiling();

        ext.register_fn(() => focused.handle.request_activate(true));
    }

    toggle_orientation(ext: Ext, window: Window<MutterWindow>) {
        const result = this.forest.toggle_orientation(
            ext.gnome_layout.layout(this.forest),
            window.entity,
            window.handle.is_maximized(),
        );
        if (!result.ok) {
            Log.warn(`toggle_orientation: ${result.why}`);
            return;
        }

        ext.gnome_layout.arrange(this.forest);
    }

    toggle_stacking(ext: Ext, window?: Window<MutterWindow>) {
        const focused = window ?? ext.gnome_windows.get_focused_window();
        if (!focused) return;

        // Disable floating if floating is enabled
        if (focused.floating) {
            focused.floating = false;
            this.auto_tile(ext, focused, false);
        }

        const fork_entity = this.forest.fork_of(focused.entity);

        if (fork_entity) {
            const fork = fork_entity;
            if (fork) {
                this.unstack(ext, fork, focused, true);
            }
        }
    }

    unstack(ext: Ext, fork: Fork, win: Window<MutterWindow>, toggled: boolean = false) {
        this.forest.unstack(
            ext.gnome_layout.layout(this.forest),
            fork,
            win.entity,
            toggled,
            leaf => new Stack(ext, leaf),
        );
        this.tile(ext, fork, fork.area);
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(ext: Ext, window: Window<MutterWindow>) {
        this.forest.create_stack(ext.gnome_layout.layout(this.forest), window.entity, leaf => new Stack(ext, leaf));
    }

    /** Draws a stack again from the tree, and places its tab bar if it has been measured */
    update_stack(_ext: Ext, stack: node.NodeStack) {
        const container = this.forest.view_of(stack);
        if (!container) return;

        // Only what differs from the last time is changed, so a retile leaves the windows as they are
        container.sync();
        if (stack.rect) container.update_positions(stack.rect);
    }

    private fetch_mode(
        ext: Ext,
        win: Window<MutterWindow>,
        ignore_focus: boolean = false,
    ): Result<Window<MutterWindow>, string> {
        if (ignore_focus) return Err('ignoring focus');

        return ext.windows.attach_target(win, ext.focus_history, ext.rules, window => this.forest.is_tiled(window));
    }
}
