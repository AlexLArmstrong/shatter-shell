import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Forest, MoveBy, MoveByCursor } from './core/forest.js';
import type { Fork } from './core/fork.js';
import type { Window } from './core/window.js';
import type { Ext } from './extension.js';
import type { MutterWindow } from './gnome/mutter_window.js';

import * as geom from './core/geom.js';
import { copy_rect, type Rect } from './core/geom.js';
import * as node from './core/node.js';
import { Orientation } from './core/orientation.js';
import * as WorkspaceEvents from './core/workspace_events.js';
import * as lib from './lib.js';
import { Result, Ok, Err } from './result.js';
import { Stack } from './stack.js';
import * as tiling from './tiling.js';

const { NodeKind } = node;

type TreeState = WorkspaceEvents.TreeState<Fork, Window<MutterWindow>, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<Window<MutterWindow>, Meta.Workspace>;
import { Log } from './log.js';

/**
 * Which fork holds each tiled window. It's read from the tree rather than stored, so that it can never
 * disagree with it, and nothing needs to keep it up to date.
 */
export class Attachments {
    constructor(private readonly forest: Forest<Stack>) {}

    /** The fork that holds the window's leaf, if it's tiled */
    get(window: WindowId): Fork | null {
        return this.forest.fork_of(window);
    }

    /** Whether the window is tiled */
    contains(window: WindowId): boolean {
        return this.get(window) !== null;
    }

    /** Every tiled window, with the fork that holds its leaf */
    iter(): Generator<[WindowId, Fork], void> {
        return this.forest.tiled();
    }
}

export class AutoTiler {
    forest: Forest<Stack>;
    readonly attached: Attachments;

    constructor(forest: Forest<Stack>) {
        this.forest = forest;
        this.attached = new Attachments(forest);
    }

    /** Finds the largest tilable window on a monitor + workspace. */
    private largest_window_on(ext: Ext, fork: Fork): Window<MutterWindow> | null {
        let largest_window = null;
        let largest_size = 0;

        const window_compare = (entity: WindowId) => {
            const window = ext.windows.get(entity);
            if (window && window.is_tilable(ext.rules)) {
                const rect = window.handle.rect();
                const size = rect.width * rect.height;
                if (size > largest_size) {
                    largest_size = size;
                    largest_window = window;
                }
            }
        };

        for (const node of this.forest.iter(fork)) {
            if (node.is_leaf()) window_compare(node.inner.entities[0]!);
        }

        return largest_window;
    }

    /** Swap window associations in the auto-tiler
     *
     * Call this when a window has swapped positions with another, so that we
     * may update the associations in the auto-tiler world.
     */
    attach_swap(ext: Ext, a: WindowId, b: WindowId) {
        const a_ent = this.attached.get(a),
            b_ent = this.attached.get(b);

        let a_win = ext.windows.get(a),
            b_win = ext.windows.get(b);

        if (!a_ent || !b_ent || !a_win || !b_win) return;

        const a_fork = a_ent,
            b_fork = b_ent;

        if (!a_fork || !b_fork) return;

        if (ext.auto_tiler) {
            if (a_win.handle.stack !== null) {
                const stack = ext.auto_tiler.forest.stacks.get(a_win.handle.stack);
                if (stack) {
                    a = stack.active;
                    a_win = ext.windows.get(a);
                    if (!a_win) return;
                }
            }

            if (b_win.handle.stack !== null) {
                const stack = ext.auto_tiler.forest.stacks.get(b_win.handle.stack);
                if (stack) {
                    b = stack.active;
                    b_win = ext.windows.get(b);
                    if (!b_win) return;
                }
            }
        }

        const a_fn = a_fork.replace_window(ext.tab_bars, a_win.entity, b_win.entity);
        const b_fn = b_fork.replace_window(ext.tab_bars, b_win.entity, a_win.entity);

        if (a_fn) a_fn();
        if (b_fn) b_fn();

        a_win.handle.show_now();
        b_win.handle.show_now();

        this.tile(ext, a_fork, a_fork.area);
        this.tile(ext, b_fork, b_fork.area);
    }

    update_toplevel(ext: Ext, fork: Fork, monitor: MonitorID, smart_gaps: boolean) {
        const rect = ext.monitor_work_area(monitor);

        fork.smart_gapped = smart_gaps && fork.right === null;

        if (!fork.smart_gapped) {
            rect.x += ext.sizes.gap_outer;
            rect.y += ext.sizes.gap_outer;
            rect.width -= ext.sizes.gap_outer * 2;
            rect.height -= ext.sizes.gap_outer * 2;
        }

        const lone = fork.left.lone_window();
        if (lone !== null) {
            const win = ext.windows.get(lone);
            if (win) {
                win.handle.smart_gapped = fork.smart_gapped;
            }
        }

        fork.area = fork.set_area(rect.copy());
        fork.length_left = Math.round(fork.prev_ratio * fork.length());
        this.tile(ext, fork, fork.area);
    }

    /** Attaches `win` to an optionally-given monitor */
    attach_to_monitor(ext: Ext, win: Window<MutterWindow>, workspace_id: MonitorWorkspaceID, smart_gaps: boolean) {
        const rect = ext.monitor_work_area(workspace_id[0]);

        if (!smart_gaps) {
            rect.x += ext.sizes.gap_outer;
            rect.y += ext.sizes.gap_outer;
            rect.width -= ext.sizes.gap_outer * 2;
            rect.height -= ext.sizes.gap_outer * 2;
        }

        const fork = this.forest.create_toplevel(win.entity, rect.copy(), workspace_id);
        this.forest.on_attach(win.entity);
        fork.smart_gapped = smart_gaps;
        win.handle.smart_gapped = smart_gaps;

        this.tile(ext, fork, rect);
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
            if (fork.is_toplevel && fork.smart_gapped && fork.right) {
                fork.smart_gapped = false;
                const rect = ext.monitor_work_area(fork.monitor);

                rect.x += ext.sizes.gap_outer;
                rect.y += ext.sizes.gap_outer;
                rect.width -= ext.sizes.gap_outer * 2;
                rect.height -= ext.sizes.gap_outer * 2;

                fork.set_area(rect);
            }

            this.tile(ext, fork, copy_rect(fork.area));
            return true;
        }

        return false;
    }

    /** Tile a window onto a workspace */
    attach_to_workspace(ext: Ext, win: Window<MutterWindow>, id: MonitorWorkspaceID) {
        if (ext.should_ignore_workspace(id[0])) {
            id = [id[0], 0];
        }

        const toplevel = this.forest.find_toplevel(id);

        if (toplevel) {
            const onto = this.largest_window_on(ext, toplevel);
            if (onto) {
                if (this.attach_to_window(ext, onto, win, { auto: 0 })) {
                    return;
                }
            }
        }

        this.attach_to_monitor(ext, win, id, ext.settings.get_smart_gaps());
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

    /** Destroy all widgets owned by this object. Call before dropping. */
    destroy(ext: Ext) {
        for (const fent of this.forest.toplevels()) {
            for (const node of this.forest.iter(fent)) {
                if (node.is_leaf()) {
                    for (const window of node.inner.entities) {
                        this.forest.on_detach(window);
                    }
                }
            }
        }

        // Forget the stacks before destroying them, so that their windows no longer find themselves in
        // one, and show again
        const stacks = Array.from(this.forest.stacks.values());
        this.forest.stacks.truncate(0);
        for (const stack of stacks) stack.destroy();

        ext.gnome_windows.show_border_on_focused();
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which workspace_events.ts
     * works out from where mutter has the trees' windows now. Running it again changes nothing.
     */
    handle_workspace_changes(ext: Ext) {
        for (const event of WorkspaceEvents.analyze(this.workspace_snapshot(ext))) {
            switch (event.kind) {
                case 'inserted': {
                    // Every target is looked up before any tree moves, as they move along a chain
                    const moves = event.trees.map(
                        ([fork, index]) => [fork, global.workspace_manager.get_workspace_by_index(index)] as const,
                    );
                    for (const [fork, workspace] of moves) {
                        if (workspace) fork.root.workspace = workspace;
                    }
                    break;
                }

                case 'removed': {
                    // The tree moves whole if nothing is tiled there yet, and its windows join the tree there otherwise
                    const fork = event.fork;
                    if (fork.detached) break;
                    if (this.forest.find_toplevel([fork.monitor, lib.workspaceID(event.to.index())]) === null) {
                        fork.root.workspace = event.to;
                    } else {
                        for (const branch of Array.from(this.forest.iter(fork))) {
                            if (!branch.is_leaf()) continue;
                            for (const entity of Array.from(branch.inner.entities)) {
                                const window = ext.windows.get(entity);
                                if (window) this.retile_on_its_workspace(ext, window);
                            }
                        }
                    }
                    break;
                }

                case 'window_moved':
                    this.retile_on_its_workspace(ext, event.window);
                    break;
            }
        }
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
                    windows.push({ window, workspace, index: indices.get(workspace) ?? -1 });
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
        const stack = this.find_stack(win)?.[1].inner;

        const prev_fork = this.attached.get(win);
        if (prev_fork) {
            const reflow_fork = this.forest.detach(prev_fork, win);

            if (reflow_fork) {
                const fork = reflow_fork;
                if (fork.is_toplevel && ext.settings.get_smart_gaps() && fork.right === null) {
                    const rect = ext.monitor_work_area(fork.monitor);
                    fork.set_area(rect);
                    fork.smart_gapped = true;
                }

                this.tile(ext, fork, fork.area);
            }

            const window = ext.windows.get(win);
            if (window) window.ignore_detach = false;
        }

        if (stack?.kind === NodeKind.STACK) this.dissolve_single_stack(ext, stack);
    }

    /** Turns a stack back into a plain window once only one window is left in it. */
    dissolve_single_stack(ext: Ext, stack: node.NodeStack) {
        if (!ext.settings.get_dissolve_single_window_stacks()) return;
        if (stack.entities.length !== 1) return;

        const entity = stack.entities[0]!;
        const fork = this.get_parent_fork(entity);
        const window = ext.windows.get(entity);
        if (fork && window) this.unstack(ext, fork, window);
    }

    /** Swaps the location of two windows if the dropped window was dropped onto its sibling */
    dropped_on_sibling(ext: Ext, win: WindowId, swap: boolean = true): boolean {
        const fork_entity = this.attached.get(win);

        if (fork_entity) {
            const cursor = lib.cursor_rect();
            const fork = fork_entity;

            if (fork) {
                const left = fork.left.lone_window();
                const right = fork.right?.lone_window() ?? null;

                if (left !== null && right !== null && fork.right) {
                    const sibling = ext.windows.get(left === win ? right : left);
                    if (sibling && (left === win || right === win)) {
                        if (sibling.handle.rect().contains_rect(cursor)) {
                            if (swap) {
                                // Both are leaves of one window without tabs, so swapping the leaves
                                // swaps the windows
                                const temp = fork.left;
                                fork.left = fork.right;
                                fork.right = temp;

                                this.tile(ext, fork, fork.area);
                            }

                            return true;
                        }
                    }
                }
            }
        }

        return false;
    }

    find_stack(entity: WindowId): [Fork, node.Node<node.NodeStack>, boolean] | null {
        const att = this.attached.get(entity);
        if (att) {
            const fork = att;
            if (fork) {
                if (fork.left.is_in_stack(entity)) {
                    return [fork, fork.left, true];
                } else if (fork.right && fork.right.is_in_stack(entity)) {
                    return [fork, fork.right, false];
                }
            }
        }

        return null;
    }

    /** Find the fork that belongs to a window */
    get_parent_fork(window: WindowId): Fork | null {
        const entity = this.attached.get(window);
        if (entity === null) return null;

        const fork = entity;

        return fork;
    }

    largest_on_workspace(ext: Ext, monitor: MonitorID, workspace: WorkspaceID): Window<MutterWindow> | null {
        const workspace_id: MonitorWorkspaceID = [monitor, workspace];
        const toplevel = this.forest.find_toplevel(workspace_id);
        if (toplevel) {
            return this.largest_window_on(ext, toplevel);
        }

        return null;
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

        if (win.handle.rect().contains_rect(cursor)) {
            via_overview = false;
        }

        const attach_mon = () => {
            const attach_to = this.largest_on_workspace(ext, monitor, workspace);
            if (attach_to) {
                this.attach_to_window(ext, attach_to, win, { auto: 0 });
            } else {
                this.attach_to_monitor(ext, win, [monitor, workspace], ext.settings.get_smart_gaps());
            }
        };

        if (via_overview) {
            this.detach_window(ext, win.entity);
            attach_mon();
            return;
        }

        let attach_to = null;
        for (const found of ext.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
            if (found != win && this.attached.contains(found.entity)) {
                attach_to = found;
                break;
            }
        }

        const fork = this.get_parent_fork(win.entity);
        if (!fork) return;

        const windowless = this.largest_on_workspace(ext, monitor, workspace) === null;

        // If it appears to not be attaching to anything, assume we are attaching to its sibling
        if (attach_to === null) {
            const left = fork.left.lone_window();
            const right = fork.right?.lone_window() ?? null;
            if (left !== null && right !== null) {
                const attaching = left === win.entity ? right : left;
                attach_to = ext.windows.get(attaching);
            } else if (!windowless) {
                this.tile(ext, fork, fork.area);
            }
        }

        if (windowless) {
            this.detach_window(ext, win.entity);
            this.attach_to_monitor(ext, win, [monitor, workspace], ext.settings.get_smart_gaps());
        } else if (attach_to) {
            this.place_or_stack(ext, win, attach_to, cursor);
        } else {
            this.detach_window(ext, win.entity);
            attach_mon();
        }
    }

    place_or_stack(
        ext: Ext,
        win: Window<MutterWindow>,
        attach_to: Window<MutterWindow>,
        cursor: Mtk.Rectangle,
    ): boolean {
        const fork = this.get_parent_fork(attach_to.entity);
        if (!fork) return true;

        const is_sibling = this.windows_are_siblings(win.entity, attach_to.entity);

        const attach_area: Rect =
            (win.handle.stack === null && attach_to.handle.stack === null && is_sibling)
            || (win.handle.stack === null && is_sibling)
                ? fork.area
                : attach_to.handle.meta.get_frame_rect();

        let placement: MoveBy | null = cursor_placement(ext, attach_area, cursor);
        const stack = ext.auto_tiler?.find_stack(attach_to.entity);

        const matching_stack = win.handle.stack !== null && win.handle.stack === attach_to.handle.stack;
        const { Left, Up, Right, Down } = tiling.Direction;

        const swap = (o: Orientation, d: tiling.Direction) => {
            fork.set_orientation(o);
            const is_left = fork.left.is_window(win.entity);
            const swap = (is_left && (d == Right || d == Down)) || (!is_left && (d == Left || d == Up));

            if (swap) {
                fork.swap_branches();
            }

            this.tile(ext, fork, fork.area);
        };

        if (placement) {
            const direction =
                placement.orientation === Orientation.HORIZONTAL
                    ? placement.swap
                        ? Left
                        : Right
                    : placement.swap
                      ? Up
                      : Down;

            if (stack) {
                if (matching_stack) {
                    ext.tiler.move_from_stack(ext, stack, win, direction, true);
                    return true;
                } else if (attach_to.handle.stack !== null) {
                    const onto_stack = ext.auto_tiler?.find_stack(attach_to.entity);
                    if (onto_stack) {
                        if (is_sibling && win.handle.stack === null) {
                            swap(placement.orientation, direction);
                            return true;
                        } else {
                            ext.tiler.move_alongside_stack(ext, onto_stack, win, direction);
                        }

                        return true;
                    }
                }
            } else if (is_sibling && win.handle.stack === null) {
                swap(placement.orientation, direction);
                return true;
            } else if (fork.is_toplevel && fork.right === null) {
                this.detach_window(ext, win.entity);
                this.attach_to_window(ext, attach_to, win, placement);
                swap(placement.orientation, direction);
                return true;
            }
        } else if (matching_stack) {
            this.tile(ext, fork, fork.area);
            return true;
        } else {
            if (attach_to.handle.stack === null) this.create_stack(ext, attach_to);

            placement = { auto: 0 };
        }

        this.detach_window(ext, win.entity);
        return this.attach_to_window(ext, attach_to, win, placement);
    }

    /** Schedules a fork to be reflowed */
    reflow(ext: Ext, win: WindowId) {
        const fork_entity = this.attached.get(win);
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

        if (focused.handle.was_tilable) {
            focused.force_tile = false;
            const fork_entity = this.attached.get(focused.entity);
            if (fork_entity) {
                this.detach_window(ext, focused.entity);
            }
            focused.floating = true;
        } else {
            focused.floating = false;
            focused.force_tile = true;
            this.auto_tile(ext, focused, false);
        }
        focused.handle.reconsider_tiling();

        ext.register_fn(() => focused.handle.request_activate(true));
    }

    toggle_orientation(ext: Ext, window: Window<MutterWindow>) {
        const result = this.toggle_orientation_(ext, window);
        if (!result.ok) {
            Log.warn(`toggle_orientation: ${result.why}`);
        }
    }

    toggle_stacking(ext: Ext, window?: Window<MutterWindow>) {
        const focused = window ?? ext.gnome_windows.get_focused_window();
        if (!focused) return;

        // Disable floating if floating is enabled
        if (focused.floating) {
            focused.floating = false;
            this.auto_tile(ext, focused, false);
        }

        const fork_entity = this.attached.get(focused.entity);

        if (fork_entity) {
            const fork = fork_entity;
            if (fork) {
                this.unstack(ext, fork, focused, true);
            }
        }
    }

    unstack(ext: Ext, fork: Fork, win: Window<MutterWindow>, toggled: boolean = false) {
        if (toggled && fork.left.is_window(win.entity)) {
            this.add_tabs(ext, fork, fork.left);
            fork.measure(ext.gnome_layout.layout(this.forest), fork.area);
        } else if (fork.left.is_in_stack(win.entity)) {
            // Only a stack of one window loses its tabs
            if (fork.left.inner.entities.length === 1) {
                this.remove_tabs(fork.left);
                fork.measure(ext.gnome_layout.layout(this.forest), fork.area);
                if (!fork.right) this.forest.reassign_to_parent(fork, fork.left);
            }
        } else if (toggled && fork.right && fork.right.is_window(win.entity)) {
            this.add_tabs(ext, fork, fork.right);
            fork.measure(ext.gnome_layout.layout(this.forest), fork.area);
        } else if (fork.right && fork.right.is_in_stack(win.entity)) {
            if (fork.right.inner.entities.length === 1) {
                this.remove_tabs(fork.right);
                fork.measure(ext.gnome_layout.layout(this.forest), fork.area);
            }
        }

        this.tile(ext, fork, fork.area);
    }

    /** Gives a leaf tabs, along with the Stack that draws them, so that it can hold more windows */
    private add_tabs(ext: Ext, fork: Fork, leaf: node.Node<node.NodeStack>) {
        if (leaf.inner.tabbed) return;

        leaf.inner.tabbed = true;
        leaf.inner.idx = this.forest.stacks.insert(new Stack(ext, leaf.inner));
    }

    /** Takes the tabs from a leaf of one window, which releases the window */
    private remove_tabs(leaf: node.Node<node.NodeStack>) {
        if (leaf.inner.idx !== null) this.forest.stacks.remove(leaf.inner.idx)?.destroy();

        leaf.inner.tabbed = false;
        leaf.inner.idx = null;
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(ext: Ext, window: Window<MutterWindow>) {
        const entity = this.attached.get(window.entity);
        if (!entity) return;

        const fork = entity;
        if (!fork) return;

        const leaf = fork.left.is_window(window.entity)
            ? fork.left
            : fork.right?.is_window(window.entity)
              ? fork.right
              : null;
        if (!leaf) return;

        this.add_tabs(ext, fork, leaf);
        fork.measure(ext.gnome_layout.layout(this.forest), fork.area);
    }

    /** Draws a stack again from the tree, and places its tab bar if it has been measured */
    update_stack(_ext: Ext, stack: node.NodeStack) {
        const container = this.forest.view_of(stack);
        if (!container) return;

        // Only what differs from the last time is changed, so a retile leaves the windows as they are
        container.sync();
        if (stack.rect) container.update_positions(stack.rect);
    }

    windows_are_siblings(a: WindowId, b: WindowId): Fork | null {
        const a_parent = this.attached.get(a);
        const b_parent = this.attached.get(b);

        if (a_parent !== null && a_parent === b_parent) {
            return a_parent;
        }

        return null;
    }

    private fetch_mode(
        ext: Ext,
        win: Window<MutterWindow>,
        ignore_focus: boolean = false,
    ): Result<Window<MutterWindow>, string> {
        if (ignore_focus) {
            return Err('ignoring focus');
        }

        const prev = ext.focus_history.previous_to(win.entity);

        if (prev === null) {
            return Err('no window has been previously focused');
        }

        const onto = ext.windows.get(prev);

        if (!onto) {
            return Err('no focus window');
        }

        if (onto.entity === win.entity) {
            return Err('tiled window and attach window are the same window');
        }

        if (!onto.is_tilable(ext.rules)) {
            return Err('focused window is not tilable');
        }

        if (onto.handle.meta.minimized) {
            return Err('previous window was minimized');
        }

        if (!this.attached.contains(onto.entity)) {
            return Err('focused window is not attached');
        }

        return onto.handle.monitor_id() == win.handle.monitor_id()
            && onto.handle.workspace_id() == win.handle.workspace_id()
            ? Ok(onto)
            : Err('window is not on the same monitor or workspace');
    }

    private toggle_orientation_(ext: Ext, focused: Window<MutterWindow>): Result<void, string> {
        if (focused.handle.is_maximized()) {
            return Err('cannot toggle maximized window');
        }

        const fork_entity = this.attached.get(focused.entity);
        if (!fork_entity) {
            return Err(`window is not attached to the tree`);
        }

        const fork = fork_entity;
        if (!fork) {
            return Err("window's fork attachment does not exist");
        }

        if (!fork.right) return Ok(void 0);

        fork.toggle_orientation();
        ext.gnome_layout.measure(this.forest, fork, fork.area);

        for (const child of this.forest.iter(fork_entity)) {
            if (child.inner.kind != NodeKind.FORK) continue;

            const child_fork = child.inner.fork;
            if (!child_fork.detached) {
                child_fork.rebalance_orientation();
                ext.gnome_layout.measure(this.forest, child_fork, child_fork.area);
            } else {
                Log.error(`toggle_orientation: Fork(${child_fork.id}) does not exist to have its orientation toggled`);
            }
        }

        ext.gnome_layout.arrange(this.forest);

        return Ok(void 0);
    }
}

/** Enables deriving the orientation that a window will be attached by the mouse position.
 *
 * A null indicates that the window should be stacked
 */
export function cursor_placement(ext: Ext, area: Rect, cursor: Mtk.Rectangle): MoveByCursor | null {
    const { LEFT, RIGHT, TOP, BOTTOM } = geom.Side;
    const { HORIZONTAL, VERTICAL } = Orientation;

    const { side } = geom.nearest_side([cursor.x, cursor.y], area, ext.settings.get_stacking_with_mouse());

    const res: [Orientation, boolean] | null =
        side === LEFT
            ? [HORIZONTAL, true]
            : side === RIGHT
              ? [HORIZONTAL, false]
              : side === TOP
                ? [VERTICAL, true]
                : side === BOTTOM
                  ? [VERTICAL, false]
                  : null;

    return res ? { orientation: res[0], swap: res[1] } : null;
}
