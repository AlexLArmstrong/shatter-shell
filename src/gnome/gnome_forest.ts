import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Forest, MoveBy, MoveByCursor } from '../core/forest.js';
import type { Fork } from '../core/fork.js';
import type { Window } from '../core/window.js';
import type { Stack } from '../stack.js';
import type { MutterWindow } from './mutter_window.js';

import { copy_rect, type Rect } from '../core/geom.js';
import * as node from '../core/node.js';
import { Direction, drop_action, drop_placement, drop_target, swaps } from '../core/placement.js';
import { Result, Err } from '../core/result.js';
import * as WorkspaceEvents from '../core/workspace_events.js';

type TreeState = WorkspaceEvents.TreeState<Fork, WindowId, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<WindowId, Meta.Workspace>;
import type { FocusHistory } from '../core/focus_history.js';
import type { TabBars } from '../core/node.js';
import type { Startup } from '../core/startup.js';
import type { TilingRules } from '../core/window.js';
import type { Windows } from '../core/windows.js';
import type { ExtensionSettings } from '../settings.js';
import type { GnomeLayout } from './gnome_layout.js';
import type { GnomeOverlay } from './gnome_overlay.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MainLoop } from './main_loop.js';
import type { MutterDesktop } from './mutter_desktop.js';

import { place_of, placement } from '../core/desktop.js';
import { Log } from '../log.js';

/**
 * The GNOME side of auto-tiling: it reads what the Forest's decisions need from GNOME, such as the
 * pointer and the windows' sizes, carries out what the Forest decides when windows are tiled,
 * dropped, swapped or toggled, and lays the trees out on screen. It exists while auto-tiling is on.
 */
export class GnomeForest {
    /** Set once auto-tiling is switched off, so that work that was waiting for later is dropped */
    private destroyed = false;

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<MutterWindow>,
        private readonly focus_history: FocusHistory<WindowId, WorkspaceID>,
        private readonly overlay: GnomeOverlay,
        private readonly startup: Startup,
        private readonly tab_bars: TabBars,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        /** Makes the tab bar that draws a leaf with tabs */
        private readonly make_bar: (leaf: node.NodeStack) => Stack,
        readonly forest: Forest<Stack>,
    ) {}

    /** Lays the tree out again around a window that the user resized, unless it fills its monitor */
    on_resized(win: Window<MutterWindow>) {
        if (!win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) this.reflow(win.entity);
    }

    /** Hides the tab bar of a tiled window that went fullscreen, and shows it again when it's back */
    on_fullscreened(win: Window<MutterWindow>) {
        if (!this.forest.is_tiled(win.entity)) return;

        const fullscreen = win.handle.meta.is_fullscreen();
        if (!fullscreen) this.reflow(win.entity);
        this.forest.bar_of(win.entity)?.set_visible(!fullscreen);
    }

    /**
     * Raises a maximized window above the tab bars, and untiles it if it was maximized onto another
     * monitor or workspace. An unmaximized window's tree is laid out again, once its animation is over.
     */
    on_maximized(win: Window<MutterWindow>) {
        if (win.handle.is_maximized()) {
            // Raise maximized to top so stacks won't appear over them.
            const actor = win.handle.meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) global.window_group.set_child_above_sibling(actor, null);

            const [monitor, workspace] = placement(this.forest.fork_of(win.entity), win.handle);
            if (monitor !== win.handle.monitor_id() || workspace !== win.handle.workspace_id()) {
                win.ignore_detach = true;
                this.detach_window(win.entity);
            }
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.main_loop.later(() => {
                if (this.destroyed) return;

                const fork = this.forest.fork_of(win.entity);
                if (fork) this.tile(fork, fork.area);
            });
        }
    }

    /**
     * Untiles a window as it's minimized, remembering where it was, and tiles it there again when it's
     * shown, if that fork is still in the tree, or anywhere otherwise
     */
    on_minimized(win: Window<MutterWindow>) {
        if (win.handle.meta.minimized) {
            const fork = this.forest.fork_of(win.entity);
            if (!fork) return;

            const attachment = this.forest.stack_id(win.entity) ?? fork.left.is_window(win.entity);
            win.handle.was_attached_to = [fork, attachment];
            this.detach_window(win.entity);
            return;
        }

        if (win.floating) return;

        if (win.handle.was_attached_to) {
            const [fork, attachment] = win.handle.was_attached_to;
            delete win.handle.was_attached_to;

            // The fork may have left the tree while the window was minimized
            if (!fork.detached) {
                if (typeof attachment === 'boolean') {
                    this.forest.attach_fork(fork, win.entity, attachment);
                    this.tile(fork, fork.area);
                    return;
                }

                const stack = this.forest.stacks.get(attachment);
                const stack_info = stack ? this.forest.stack_of(stack.active) : null;
                if (stack && stack_info) {
                    this.forest.on_attach(win.entity);
                    node.stack_insert(this.tab_bars, stack_info[1].inner, win.entity, true);
                    stack.activate(win.entity);
                    this.tile(fork, fork.area);
                    return;
                }
            }
        }

        this.auto_tile(win, false);
    }

    /**
     * Shows the focused window's tab in its stack, unmaximizes the windows that would cover it, and
     * deals with the window that was focused before, as {@link Windows.previous_focus} says
     */
    on_focused(win: Window<MutterWindow>) {
        this.forest.bar_of(win.entity)?.activate(win.entity);

        for (const other of this.windows.to_unmaximize(win, this.rules)) other.handle.meta.unmaximize();

        const previous = this.focus_history.previous;
        if (!win.is_tilable(this.rules) || previous === null) return;

        const prev = this.windows.get(previous);
        if (!prev || !this.forest.is_tiled(previous)) return;

        switch (
            this.windows.previous_focus(win, prev, prev.handle.actor_exists(), this.forest.stack_id(previous) !== null)
        ) {
            case 'unmaximize':
                prev.handle.meta.unmaximize();
                break;
            case 'unmaximize_and_restack':
                prev.handle.meta.unmaximize();
                this.forest.bar_of(previous)?.restack();
                break;
        }
    }

    /**
     * Focuses the window that takes a closed one's place: its sibling in the tree, or, for a window of a
     * stack, a window of the same stack. Then the closed window leaves the tree.
     */
    on_destroyed(window: Window<MutterWindow>) {
        const win = window.entity;
        const stack = this.forest.stack_id(win);

        const fork = this.forest.fork_of(win);
        if (fork?.right && fork.right.is_window(win)) {
            this.windows.get(fork.right.inner.entities[0]!)?.handle.request_activate();
        }

        const stack_node = this.forest.stack_of(win)?.[1].inner;

        this.detach_window(win);

        // If destroyed window belonged to a stack, ensure that the next window
        // to be focused is also a window in the same stack
        if (stack !== null) {
            const stack_object = this.forest.stacks.get(stack);
            const remaining = stack_node?.kind === node.NodeKind.STACK ? (stack_node.entities[0] ?? null) : null;
            const next = this.windows.focus_after_stack_close(
                win,
                stack,
                this.focus_history.current,
                this.focus_history.current === null ? null : this.forest.stack_id(this.focus_history.current),
                stack_object?.active ?? null,
                remaining,
            );

            if (next !== null) {
                this.focus_history.restart_from(next);
                this.windows.get(next)?.handle.request_activate();
            }
        }
    }

    /** Tiles a window that may be tiled now, unless it's minimized, and untiles one that may not */
    on_tilable_changed(win: Window<MutterWindow>, tilable: boolean) {
        if (tilable) {
            if (!win.handle.meta.minimized) this.auto_tile(win, this.startup.starting);
        } else if (!win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) {
            // A maximized or fullscreen window keeps its place in the tree for when it's back
            this.detach_window(win.entity);
        }
    }

    /** The size of a window, by which the largest window of a tree is found, or null if it may not be tiled */
    private size_of(): (window: WindowId) => number | null {
        return entity => {
            const window = this.windows.get(entity);
            if (!window?.is_tilable(this.rules)) return null;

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

        for (const entity of swapped.windows) this.windows.get(entity)?.handle.visibility.show_now();
        for (const fork of swapped.forks) this.tile(fork, fork.area);
    }

    /** Starts a tree of `win` on a monitor and workspace */
    attach_to_monitor(win: Window<MutterWindow>, workspace_id: MonitorWorkspaceID) {
        const fork = this.forest.trees.add_tree(win.entity, workspace_id);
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
        const target = this.forest.trees.tile_target(id, this.size_of());
        const onto = target.onto === null ? undefined : this.windows.get(target.onto);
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
        this.destroyed = true;
        for (const bar of this.forest.release_all()) bar.destroy();

        this.gnome_windows.show_border_on_focused();
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which the Forest works out
     * from where mutter has the trees' windows now. Running it again changes nothing.
     */
    handle_workspace_changes() {
        this.forest.trees.settle(this.workspace_snapshot(), entity => {
            const window = this.windows.get(entity);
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
                    const window = this.windows.get(entity);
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
        if (window.is_tilable(this.rules)) {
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

            const window = this.windows.get(win);
            if (window) window.ignore_detach = false;
        }

        if (stack) this.dissolve_single_stack(stack);
    }

    /** Takes the tabs from a stack once only one window is left in it, leaving a plain window */
    dissolve_single_stack(stack: node.NodeStack) {
        if (!this.settings.get_dissolve_single_window_stacks()) return;
        if (!stack.tabbed || stack.entities.length !== 1) return;

        const entity = stack.entities[0]!;
        const fork = this.forest.fork_of(entity);
        const window = this.windows.get(entity);
        if (fork && window) this.unstack(fork, window);
    }

    /** The largest window on a monitor and workspace, if any is tiled there */
    largest_on_workspace(monitor: MonitorID, workspace: WorkspaceID): Window<MutterWindow> | null {
        const tree = this.forest.find_toplevel([monitor, workspace]);
        const largest = tree ? this.forest.trees.largest(tree, this.size_of()) : null;
        return largest === null ? null : (this.windows.get(largest) ?? null);
    }

    /** Performed when a window that has been dropped is destined to be tiled
     *
     * ## Implementation Notes
     *
     * - If the window is dropped onto a window, tile onto it
     * - If no window is present, tile onto the monitor
     */
    on_drop(win: Window<MutterWindow>, via_overview: boolean = false) {
        const [cursor, monitor] = this.desktop.pointer();
        const workspace = this.desktop.active_workspace();

        let under_pointer: Window<MutterWindow> | null = null;
        for (const found of this.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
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
            sibling: sibling === null ? null : (this.windows.get(sibling) ?? null),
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
        const win_stack = this.forest.stack_id(win.entity);

        // Beside its sibling, a window that isn't stacked takes a side of their fork
        const area: Rect = win_stack === null && sibling ? fork.area : attach_to.handle.meta.get_frame_rect();
        const placement = drop_placement(area, [cursor.x, cursor.y], this.settings.get_stacking_with_mouse());
        const stack = this.forest.stack_of(attach_to.entity);

        const action = drop_action({
            placement,
            target_stacked: stack !== null,
            same_stack: win_stack !== null && win_stack === this.forest.stack_id(attach_to.entity),
            in_stack: win_stack !== null,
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
                if (stack) this.move_from_stack(stack, win, action.direction, true);
                return true;
            case 'move_alongside_stack':
                if (stack) this.move_alongside_stack(stack, win, action.direction);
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
                if (stack === null) this.create_stack(attach_to);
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

        this.main_loop.later(() => {
            const fork = fork_entity;
            if (fork) this.tile(fork, fork.area);
        });
    }

    tile(fork: Fork, area: Rect) {
        this.gnome_layout.tile(this.forest, fork, area);
    }

    toggle_floating() {
        const focused = this.gnome_windows.get_focused_window();
        if (!focused) return;

        if (focused.toggle_floating(focused.handle.was_tilable) === 'untile') {
            this.detach_window(focused.entity);
        } else {
            this.auto_tile(focused, false);
        }
        this.gnome_windows.reconsider(focused);

        this.main_loop.later(() => focused.handle.request_activate(true));
    }

    toggle_orientation(window: Window<MutterWindow>) {
        const result = this.forest.toggle_orientation(
            this.gnome_layout.layout(this.forest),
            window.entity,
            window.handle.is_maximized(),
        );
        if (!result.ok) {
            Log.warn(`toggle_orientation: ${result.why}`);
            return;
        }

        this.gnome_layout.arrange(this.forest);
    }

    toggle_stacking(window?: Window<MutterWindow>) {
        const focused = window ?? this.gnome_windows.get_focused_window();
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
        this.forest.tabs.unstack(this.gnome_layout.layout(this.forest), fork, win.entity, toggled, this.make_bar);
        this.tile(fork, fork.area);
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(window: Window<MutterWindow>) {
        this.forest.tabs.create_stack(this.gnome_layout.layout(this.forest), window.entity, this.make_bar);
    }

    /** Moves the focused window out of a stack, beside it on the side of `direction` */
    move_alongside_stack(
        [fork, branch, is_left]: [Fork, node.Node<node.NodeStack>, boolean],
        focused: Window<MutterWindow>,
        direction: Direction,
    ) {
        this.forest.trees.unsmart(fork);
        node.stack_remove(this.tab_bars, branch.inner, focused.entity);
        this.forest.tabs.put_beside_stack(fork, is_left, focused.entity, direction);

        this.tile(fork, fork.area);
        this.follow(focused);
    }

    /**
     * Moves the focused window of a stack in a direction, as {@link Forest.move_in_stack} does, or takes
     * the tabs away from a stack of one window
     */
    move_from_stack(
        [fork, branch, is_left]: [Fork, node.Node<node.NodeStack>, boolean],
        focused: Window<MutterWindow>,
        direction: Direction,
        force_detach: boolean = false,
    ) {
        const leaf = branch.inner;

        if (leaf.entities.length === 1) {
            this.toggle_stacking();
            this.follow(focused);
            return;
        }

        this.forest.trees.unsmart(fork);

        if (this.forest.tabs.move_in_stack(fork, is_left, focused.entity, direction, force_detach)) {
            this.tile(fork, fork.area);
            this.follow(focused);
        }

        if (direction === Direction.Left || direction === Direction.Right)
            this.gnome_layout.update_stack(this.forest, leaf);
        this.dissolve_single_stack(leaf);
    }

    /** Shows the overlay on a window once it has moved there, and focuses it */
    private follow(window: Window<MutterWindow>) {
        this.main_loop.later(() => {
            this.overlay.place(window.handle.rect());
            window.handle.request_activate(false);
        });
    }

    private fetch_mode(win: Window<MutterWindow>, ignore_focus: boolean = false): Result<Window<MutterWindow>, string> {
        if (ignore_focus) return Err('ignoring focus');

        return this.windows.attach_target(win, this.focus_history, this.rules, window => this.forest.is_tiled(window));
    }
}
