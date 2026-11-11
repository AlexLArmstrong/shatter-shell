import Meta from 'gi://Meta';

import type { Branch } from '../core/branch.js';
import type { Forest, MoveBy } from '../core/forest.js';
import type { Window } from '../core/window.js';
import type { MutterWindow } from './mutter_window.js';

import { copy_rect, type Rect } from '../core/geom.js';
import * as node from '../core/node.js';
import { Direction } from '../core/placement.js';
import { Result, Err } from '../core/result.js';
import * as WorkspaceEvents from '../core/workspace_events.js';
import { GnomeTabBar } from './gnome_tab_bar.js';

type TreeState = WorkspaceEvents.TreeState<Branch, WindowId, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<WindowId, Meta.Workspace>;
import type { FocusHistory } from '../core/focus_history.js';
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
import { stack_insert, stack_remove } from '../core/leaf.js';
import * as Rearrange from '../core/rearrange.js';
import * as Tabs from '../core/tabs.js';
import * as Trees from '../core/trees.js';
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
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        /** Makes the tab bar that draws a leaf with tabs */
        private readonly make_bar: (leaf: node.Leaf) => GnomeTabBar,
        readonly forest: Forest,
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
        const bar = this.forest.bar_of(win.entity);
        if (bar instanceof GnomeTabBar) bar.set_visible(!fullscreen);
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

            const [monitor, workspace] = placement(this.forest.branch_of(win.entity), win.handle);
            if (monitor !== win.handle.monitor_id() || workspace !== win.handle.workspace_id()) {
                win.ignore_detach = true;
                this.detach_window(win.entity);
            }
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.main_loop.later(() => {
                if (this.destroyed) return;

                const branch = this.forest.branch_of(win.entity);
                if (branch) this.tile(branch, branch.area);
            });
        }
    }

    /**
     * Untiles a window as it's minimized, remembering where it was, and tiles it there again when it's
     * shown, if that branch is still in the tree, or anywhere otherwise
     */
    on_minimized(win: Window<MutterWindow>) {
        if (win.handle.meta.minimized) {
            const branch = this.forest.branch_of(win.entity);
            if (!branch) return;

            const attachment = this.forest.stack_of(win.entity)?.[1].inner ?? branch.left.is_window(win.entity);
            win.handle.was_attached_to = [branch, attachment];
            this.detach_window(win.entity);
            return;
        }

        if (win.floating) return;

        if (win.handle.was_attached_to) {
            const [branch, attachment] = win.handle.was_attached_to;
            delete win.handle.was_attached_to;

            if (typeof attachment === 'boolean') {
                // The branch may have left the tree while the window was minimized
                if (!branch.detached) {
                    this.forest.attach_branch(branch, win.entity, attachment);
                    this.tile(branch, branch.area);
                    return;
                }
            } else {
                // The stack may have left the tree, or lost its tabs, while the window was minimized
                const parent = attachment.parent;
                const bar = attachment.bar;
                if (parent && attachment.tabbed && bar) {
                    this.forest.on_attach(win.entity);
                    stack_insert(attachment, win.entity, true);
                    bar.activate(win.entity);
                    this.tile(parent, parent.area);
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
            this.windows.previous_focus(win, prev, prev.handle.actor_exists(), this.forest.stack_of(previous) !== null)
        ) {
            case 'unmaximize':
                prev.handle.meta.unmaximize();
                break;
            case 'unmaximize_and_restack':
                prev.handle.meta.unmaximize();
                const bar = this.forest.bar_of(previous);
                if (bar instanceof GnomeTabBar) bar.restack();
                break;
        }
    }

    /**
     * Focuses the window that takes a closed one's place: its sibling in the tree, or, for a window of a
     * stack, a window of the same stack. Then the closed window leaves the tree.
     */
    on_destroyed(window: Window<MutterWindow>) {
        const win = window.entity;
        const stack = this.forest.stack_of(win)?.[1].inner ?? null;

        const branch = this.forest.branch_of(win);
        if (branch?.right && branch.right.is_window(win)) {
            this.windows.get(branch.right.inner.entities[0]!)?.handle.request_activate();
        }

        const stack_node = this.forest.stack_of(win)?.[1].inner;

        this.detach_window(win);

        // If destroyed window belonged to a stack, ensure that the next window
        // to be focused is also a window in the same stack
        if (stack !== null) {
            const remaining = stack_node?.kind === node.NodeKind.LEAF ? (stack_node.entities[0] ?? null) : null;
            const next = this.windows.focus_after_stack_close(
                win,
                stack,
                this.focus_history.current,
                this.focus_history.current === null
                    ? null
                    : (this.forest.stack_of(this.focus_history.current)?.[1].inner ?? null),
                stack.bar ? stack.active : null,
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
        const swapped = Rearrange.swap_windows(this.forest, a, b);
        if (!swapped) return;

        for (const entity of swapped.windows) this.windows.get(entity)?.handle.visibility.show_now();
        for (const branch of swapped.branches) this.tile(branch, branch.area);
    }

    /** Starts a tree of `win` on a monitor and workspace */
    attach_to_monitor(win: Window<MutterWindow>, workspace_id: MonitorWorkspaceID) {
        const branch = Trees.add_tree(this.forest, win.entity, workspace_id);
        win.handle.smart_gapped = branch.smart_gapped;

        this.tile(branch, copy_rect(branch.area));
    }

    /** Tiles a window into another */
    attach_to_window(
        attachee: Window<MutterWindow>,
        attacher: Window<MutterWindow>,
        move_by: MoveBy,
        stack_from_left: boolean = true,
    ): boolean {
        const attached = Trees.attach_window(this.forest, attachee.entity, attacher.entity, move_by, stack_from_left);

        if (attached) {
            const branch = attached;
            this.tile(branch, copy_rect(branch.area));
            return true;
        }

        return false;
    }

    /** Tiles a window on a monitor and workspace, where {@link Forest.tile_target} says */
    attach_to_workspace(win: Window<MutterWindow>, id: MonitorWorkspaceID) {
        const target = Trees.tile_target(this.forest, id, this.size_of());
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
        for (const bar of Trees.release_all(this.forest)) bar.destroy();

        this.gnome_windows.show_border_on_focused();
    }

    /**
     * Brings every tree up to date with what happened to the workspaces, which the Forest works out
     * from where mutter has the trees' windows now. Running it again changes nothing.
     */
    handle_workspace_changes() {
        Trees.settle(this.forest, this.workspace_snapshot(), entity => {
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
        for (const branch of this.forest.toplevels()) {
            const windows: Array<WindowState> = [];
            for (const side of this.forest.iter(branch)) {
                if (!side.is_leaf()) continue;

                for (const entity of side.inner.entities) {
                    const window = this.windows.get(entity);
                    if (!window?.handle.actor_exists() || window.handle.meta.is_on_all_workspaces()) continue;

                    const workspace = window.handle.meta.get_workspace();
                    windows.push({ window: entity, workspace, index: indices.get(workspace) ?? -1 });
                }
            }

            trees.push({ branch, index: indices.get(branch.root.workspace) ?? -1, windows });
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

    /** Detaches the window from a tiling side, if it is attached to one. */
    detach_window(win: WindowId) {
        const stack = this.forest.stack_of(win)?.[1].inner;

        const prev_branch = this.forest.branch_of(win);
        if (prev_branch) {
            const reflow_branch = Trees.detach(this.forest, prev_branch, win);

            if (reflow_branch) this.tile(reflow_branch, reflow_branch.area);

            const window = this.windows.get(win);
            if (window) window.ignore_detach = false;
        }

        if (stack) this.dissolve_single_stack(stack);
    }

    /** Takes the tabs from a stack once only one window is left in it, leaving a plain window */
    dissolve_single_stack(stack: node.Leaf) {
        if (!this.settings.get_dissolve_single_window_stacks()) return;
        if (!stack.tabbed || stack.entities.length !== 1) return;

        const entity = stack.entities[0]!;
        const branch = this.forest.branch_of(entity);
        const window = this.windows.get(entity);
        if (branch && window) this.unstack(branch, window);
    }

    /** The largest window on a monitor and workspace, if any is tiled there */
    largest_on_workspace(monitor: MonitorID, workspace: WorkspaceID): Window<MutterWindow> | null {
        const tree = this.forest.find_toplevel([monitor, workspace]);
        const largest = tree ? Trees.largest(this.forest, tree, this.size_of()) : null;
        return largest === null ? null : (this.windows.get(largest) ?? null);
    }

    /** Schedules a branch to be reflowed */
    reflow(win: WindowId) {
        const branch_entity = this.forest.branch_of(win);
        if (!branch_entity) return;

        this.main_loop.later(() => {
            const branch = branch_entity;
            if (branch) this.tile(branch, branch.area);
        });
    }

    tile(branch: Branch, area: Rect) {
        this.gnome_layout.tile(this.forest, branch, area);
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
        const result = Rearrange.toggle_orientation(
            this.forest,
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

        const branch_entity = this.forest.branch_of(focused.entity);

        if (branch_entity) {
            const branch = branch_entity;
            if (branch) {
                this.unstack(branch, focused, true);
            }
        }
    }

    unstack(branch: Branch, win: Window<MutterWindow>, toggled: boolean = false) {
        Tabs.unstack(this.forest, this.gnome_layout.layout(this.forest), branch, win.entity, toggled, this.make_bar);
        this.tile(branch, branch.area);
    }

    /** Gives the leaf of a window tabs, if it has none yet */
    create_stack(window: Window<MutterWindow>) {
        Tabs.create_stack(this.forest, this.gnome_layout.layout(this.forest), window.entity, this.make_bar);
    }

    /** Moves the focused window out of a stack, beside it on the side of `direction` */
    move_alongside_stack(
        [branch, side, is_left]: [Branch, node.Node<node.Leaf>, boolean],
        focused: Window<MutterWindow>,
        direction: Direction,
    ) {
        Trees.unsmart(this.forest, branch);
        stack_remove(side.inner, focused.entity);
        Tabs.put_beside_stack(this.forest, branch, is_left, focused.entity, direction);

        this.tile(branch, branch.area);
        this.follow(focused);
    }

    /**
     * Moves the focused window of a stack in a direction, as {@link Forest.move_in_stack} does, or takes
     * the tabs away from a stack of one window
     */
    move_from_stack(
        [branch, side, is_left]: [Branch, node.Node<node.Leaf>, boolean],
        focused: Window<MutterWindow>,
        direction: Direction,
        force_detach: boolean = false,
    ) {
        const leaf = side.inner;

        if (leaf.entities.length === 1) {
            this.toggle_stacking();
            this.follow(focused);
            return;
        }

        Trees.unsmart(this.forest, branch);

        if (Tabs.move_in_stack(this.forest, branch, is_left, focused.entity, direction, force_detach)) {
            this.tile(branch, branch.area);
            this.follow(focused);
        }

        if (direction === Direction.Left || direction === Direction.Right) leaf.bar?.update();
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
