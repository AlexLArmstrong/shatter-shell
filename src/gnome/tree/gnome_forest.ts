import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Forest, MoveBy } from '../../core/tree/forest.js';
import type { Fork } from '../../core/tree/fork.js';
import type { ShatterWindow } from '../../core/windows/shatter_window.js';
import type { Window } from '../../core/windows/window.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';

import { Result, Err } from '../../core/common/result.js';
import * as WorkspaceEvents from '../../core/desktop/workspace_events.js';
import * as node from '../../core/tree/node.js';
import { Direction } from '../../core/tree/placement.js';
import { GnomeTabBar } from './gnome_tab_bar.js';

type TreeState = WorkspaceEvents.TreeState<Fork, GShatterWindow, Meta.Workspace>;
type WindowState = WorkspaceEvents.WindowState<GShatterWindow, Meta.Workspace>;
import type { Startup } from '../../core/common/startup.js';
import type { FocusHistory } from '../../core/windows/focus_history.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeOverlay } from '../tiler/gnome_overlay.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { GnomeLayout } from './gnome_layout.js';

import { place_of, placement } from '../../core/desktop/desktop.js';
import * as Rearrange from '../../core/tree/rearrange.js';
import * as Tabs from '../../core/tree/tabs.js';
import * as Trees from '../../core/tree/trees.js';
import { Log } from '../common/log.js';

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
        private readonly windows: Windows<GShatterWindow>,
        private readonly focus_history: FocusHistory<WindowId, WorkspaceID>,
        private readonly overlay: GnomeOverlay,
        private readonly startup: Startup,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        private readonly make_bar: (leaf: node.NodeLeaf) => GnomeTabBar,
        readonly forest: Forest,
    ) {}

    /** Lays the tree out again around a window that the user resized, unless it fills its monitor */
    on_resized(win: Window<GShatterWindow>) {
        if (!win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) this.reflow(win.handle);
    }

    /** Hides the tab bar of a tiled window that went fullscreen, and shows it again when it's back */
    on_fullscreened(win: Window<GShatterWindow>) {
        if (!this.forest.is_tiled(win.handle)) return;

        const fullscreen = win.handle.meta.is_fullscreen();
        if (!fullscreen) this.reflow(win.handle);
        const bar = this.forest.bar_of(win.handle);
        if (bar instanceof GnomeTabBar) bar.set_visible(!fullscreen);
    }

    /** Raises a maximized window above the tab bars, and untiles it if it was maximized elsewhere */
    on_maximized(win: Window<GShatterWindow>) {
        if (win.handle.is_maximized()) {
            const actor = win.handle.meta.get_compositor_private<Meta.WindowActor | null>();
            if (actor) global.window_group.set_child_above_sibling(actor, null);

            const [monitor, workspace] = placement(this.forest.fork_of(win.handle), win.handle);
            if (monitor !== win.handle.monitor_id() || workspace !== win.handle.workspace_id()) {
                this.detach_window(win.handle, false);
            }
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.main_loop.later(() => {
                if (this.destroyed) return;

                const fork = this.forest.fork_of(win.handle);
                if (fork) this.tile(fork, fork.area);
            });
        }
    }

    /** Untiles a window as it's minimized, and tiles it where it was again when it's shown, if it can */
    on_minimized(win: Window<GShatterWindow>) {
        if (win.handle.meta.minimized) {
            const fork = this.forest.fork_of(win.handle);
            if (!fork) return;

            const attachment = this.forest.stack_of(win.handle)?.[1].inner ?? fork.left.is_window(win.id);
            win.handle.was_attached_to = [fork, attachment];
            // Keep the stack alive so that the window can return to it when restored
            this.detach_window(win.handle, true, false);
            return;
        }

        if (win.floating) return;

        if (win.handle.was_attached_to) {
            const [fork, attachment] = win.handle.was_attached_to;
            delete win.handle.was_attached_to;

            if (typeof attachment === 'boolean') {
                // The fork may have left the tree while the window was minimized
                if (!fork.detached) {
                    Trees.attach_fork(this.forest, fork, win.handle, attachment);
                    this.tile(fork, fork.area);
                    return;
                }
            } else {
                // The stack may have left the tree, or lost its tabs, while the window was minimized
                const parent = attachment.parent;
                const bar = attachment.bar;
                if (parent && attachment.tabbed && bar) {
                    this.forest.on_attach(win.handle);
                    attachment.insert(win.handle, true);
                    bar.activate(win.id);
                    this.tile(parent, parent.area);
                    return;
                }
            }
        }

        this.auto_tile(win, false);
    }

    on_focused(win: Window<GShatterWindow>) {
        this.forest.bar_of(win.handle)?.activate(win.id);

        for (const other of this.windows.to_unmaximize(win, this.rules)) other.handle.meta.unmaximize();

        const previous = this.focus_history.previous;
        if (!win.is_tilable(this.rules) || previous === null) return;

        const prev = this.windows.get(previous);
        if (!prev || !this.forest.is_tiled(prev.handle)) return;

        switch (
            this.windows.previous_focus(
                win,
                prev,
                prev.handle.actor_exists(),
                this.forest.stack_of(prev.handle) !== null,
            )
        ) {
            case 'unmaximize':
                prev.handle.meta.unmaximize();
                break;
            case 'unmaximize_and_restack':
                prev.handle.meta.unmaximize();
                const bar = this.forest.bar_of(prev.handle);
                if (bar instanceof GnomeTabBar) bar.restack();
                break;
        }
    }

    /** Focuses the window that takes a closed one's place, and lets the closed one leave the tree */
    on_destroyed(window: Window<GShatterWindow>) {
        const win = window.handle;
        const stack = this.forest.stack_of(win)?.[1].inner ?? null;

        this.detach_window(win);

        if (stack !== null) {
            // The stack no longer holds the closed window
            const remaining = stack.windows[0]?.id ?? null;
            const current =
                this.focus_history.current === null ? undefined : this.windows.get(this.focus_history.current);
            const next = this.windows.focus_after_stack_close(
                win.id,
                stack,
                this.focus_history.current,
                current ? (this.forest.stack_of(current.handle)?.[1].inner ?? null) : null,
                stack.bar ? stack.active.id : null,
                remaining,
            );

            if (next !== null) {
                this.focus_history.restart_from(next);
                this.windows.get(next)?.handle.request_activate();
            }
        }
    }

    /** Tiles a window that may be tiled now, unless it's minimized, and untiles one that may not */
    on_tilable_changed(win: Window<GShatterWindow>, tilable: boolean) {
        if (tilable) {
            if (!win.handle.meta.minimized) this.auto_tile(win, this.startup.starting);
        } else if (!win.handle.is_maximized() && !win.handle.meta.is_fullscreen()) {
            // A maximized or fullscreen window keeps its place in the tree for when it's back
            this.detach_window(win.handle);
        }
    }

    /** The size of a window, by which the largest window of a tree is found, or null if it may not be tiled */
    private size_of(): (window: ShatterWindow) => number | null {
        return handle => {
            const window = this.windows.get(handle.id);
            if (!window?.is_tilable(this.rules)) return null;

            const rect = window.handle.frame();
            return rect.width * rect.height;
        };
    }

    /** Swaps two windows in the tree, as the keyboard swapped them */
    attach_swap(a: GShatterWindow, b: GShatterWindow) {
        const swapped = Rearrange.swap_windows(this.forest, a, b);
        if (!swapped) return;

        for (const window of swapped.windows) this.windows.get(window.id)?.handle.visibility.show_now();
        for (const fork of swapped.forks) this.tile(fork, fork.area);
    }

    /** Starts a tree of `win` on a monitor and workspace */
    attach_to_monitor(win: Window<GShatterWindow>, workspace_id: MonitorWorkspaceID) {
        const fork = Trees.add_tree(this.forest, win.handle, workspace_id);
        win.handle.smart_gapped = fork.smart_gapped;

        this.tile(fork, fork.area.copy());
    }

    attach_to_window(
        attachee: Window<GShatterWindow>,
        attacher: Window<GShatterWindow>,
        move_by: MoveBy,
        stack_from_left: boolean = true,
    ): boolean {
        const attached = Trees.attach_window(this.forest, attachee.handle, attacher.handle, move_by, stack_from_left);

        if (attached) {
            const fork = attached;
            this.tile(fork, fork.area.copy());
            return true;
        }

        return false;
    }

    /** Tiles a window on a monitor and workspace, where {@link Trees.tile_target} says */
    attach_to_workspace(win: Window<GShatterWindow>, id: MonitorWorkspaceID) {
        const target = Trees.tile_target(this.forest, id, this.size_of());
        const onto = target.onto === null ? undefined : this.windows.get(target.onto.id);
        if (onto && this.attach_to_window(onto, win, { auto: 0 })) return;

        this.attach_to_monitor(win, target.id);
    }

    /** Tiles a window beside the one focused before it, or else where the workspace's tree takes it */
    auto_tile(win: Window<GShatterWindow>, ignore_focus: boolean = false) {
        const result = this.fetch_mode(win, ignore_focus);
        this.detach_window(win.handle);
        if (!result.ok) {
            Log.debug(`attach to workspace: ${result.why}`);
            this.attach_to_workspace(win, place_of(win.handle));
        } else {
            Log.debug(`attaching to window ${win.id}`);
            this.attach_to_window(result.value, win, { auto: 0 });
        }
    }

    /** Untiles every window and destroys the tab bars. Call before dropping. */
    destroy() {
        this.destroyed = true;
        for (const bar of Trees.release_all(this.forest)) bar.destroy();

        this.gnome_windows.show_border_on_focused();
    }

    /** Brings every tree up to date with what happened to the workspaces. Running it again changes nothing. */
    handle_workspace_changes() {
        Trees.settle(this.forest, this.workspace_snapshot(), handle => {
            const window = this.windows.get(handle.id);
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
        for (const { root: fork } of this.forest.trees) {
            const windows: Array<WindowState> = [];
            for (const side of this.forest.iter(fork)) {
                if (!side.is_leaf()) continue;

                for (const handle of side.inner.windows) {
                    const window = this.windows.get(handle.id);
                    if (!window?.handle.actor_exists() || window.handle.meta.is_on_all_workspaces()) continue;

                    const workspace = window.handle.meta.get_workspace();
                    windows.push({ window: window.handle, workspace, index: indices.get(workspace) ?? -1 });
                }
            }

            trees.push({ fork, index: indices.get(fork.tree.workspace) ?? -1, windows });
        }

        return trees;
    }

    /** Takes a window out of its tree, and tiles it on the workspace where mutter has it now */
    private retile_on_its_workspace(window: Window<GShatterWindow>) {
        if (window.is_tilable(this.rules)) {
            this.detach_window(window.handle, false);
            this.attach_to_workspace(window, place_of(window.handle));
        } else {
            this.detach_window(window.handle);
        }
    }

    /**
     * Detaches a window from its tree, if it's tiled. `untiling` is false when it only moves to another
     * place in the trees, so that it keeps the position it returns to once it's untiled.
     * `dissolve_stack` is false when it's expected to return to its stack.
     */
    detach_window(win: GShatterWindow, untiling: boolean = true, dissolve_stack: boolean = true) {
        const stack = dissolve_stack ? this.forest.stack_of(win)?.[1].inner : null;

        const prev_fork = this.forest.fork_of(win);
        if (prev_fork) {
            const reflow_fork = Trees.detach(this.forest, prev_fork, win, untiling);

            if (reflow_fork) this.tile(reflow_fork, reflow_fork.area);
        }

        if (stack) this.dissolve_single_stack(stack);
    }

    /** Takes the tabs from a stack once only one window is left in it, leaving a plain window */
    dissolve_single_stack(stack: node.NodeLeaf) {
        if (!this.settings.get_dissolve_single_window_stacks()) return;
        if (!stack.tabbed || stack.windows.length !== 1) return;

        const handle = stack.windows[0]!;
        const fork = this.forest.fork_of(handle);
        const window = this.windows.get(handle.id);
        if (fork && window) this.unstack(fork, window);
    }

    /** The largest window on a monitor and workspace, if any is tiled there */
    largest_on_workspace(monitor: MonitorID, workspace: WorkspaceID): Window<GShatterWindow> | null {
        const tree = this.forest.find_tree([monitor, workspace]);
        const largest = tree ? Trees.largest(this.forest, tree.root, this.size_of()) : null;
        return largest === null ? null : (this.windows.get(largest.id) ?? null);
    }

    /** Lays out the tree of a window again, once the main loop is idle */
    reflow(win: GShatterWindow) {
        if (!this.forest.is_tiled(win)) return;

        // The window may have left its fork, or auto-tiling been switched off, by then
        this.main_loop.later(() => {
            if (this.destroyed) return;

            const fork = this.forest.fork_of(win);
            if (fork) this.tile(fork, fork.area);
        });
    }

    tile(fork: Fork, area: Mtk.Rectangle) {
        this.gnome_layout.tile(this.forest, fork, area);
    }

    toggle_floating() {
        const focused = this.gnome_windows.get_focused_window();
        if (!focused) return;

        if (focused.toggle_floating(focused.handle.was_tilable) === 'untile') {
            this.detach_window(focused.handle);
        } else {
            this.auto_tile(focused, false);
        }
        this.gnome_windows.reconsider(focused);

        this.main_loop.later(() => focused.handle.request_activate(true));
    }

    toggle_orientation(window: Window<GShatterWindow>) {
        const result = Rearrange.toggle_orientation(
            this.forest,
            this.gnome_layout.layout(this.forest),
            window.handle,
            window.handle.is_maximized(),
        );
        if (!result.ok) {
            Log.warn(`toggle_orientation: ${result.why}`);
            return;
        }

        this.gnome_layout.arrange(this.forest);
    }

    toggle_stacking(window?: Window<GShatterWindow>) {
        const focused = window ?? this.gnome_windows.get_focused_window();
        if (!focused) return;

        if (focused.floating) {
            focused.floating = false;
            this.auto_tile(focused, false);
        }

        const fork = this.forest.fork_of(focused.handle);
        if (fork) this.unstack(fork, focused, true);
    }

    unstack(fork: Fork, win: Window<GShatterWindow>, toggled: boolean = false) {
        const changed = Tabs.unstack(this.forest, fork, win.handle, toggled, this.make_bar);
        if (changed) this.tile(changed, changed.area);
    }

    create_stack(window: Window<GShatterWindow>) {
        const changed = Tabs.create_stack(this.forest, window.handle, this.make_bar);
        if (changed) this.tile(changed, changed.area);
    }

    /** Moves the focused window from where it's tiled to beside the stack of `target`, on the side of `direction` */
    move_alongside_stack(target: GShatterWindow, focused: Window<GShatterWindow>, direction: Direction) {
        const old_stack = this.forest.stack_of(focused.handle)?.[1].inner ?? null;
        const { left, beside } = Tabs.move_beside_stack(this.forest, focused.handle, target, direction);

        if (left) this.tile(left, left.area);
        if (old_stack) this.dissolve_single_stack(old_stack);

        if (!beside) {
            this.auto_tile(focused, false);
            return;
        }

        this.tile(beside, beside.area);
        this.follow(focused);
    }

    /**
     * Moves the focused window of a stack in a direction, as {@link Tabs.move_in_stack} does, or takes
     * the tabs away from a stack of one window
     */
    move_from_stack(
        [fork, side, is_left]: [Fork, node.Node<node.NodeLeaf>, boolean],
        focused: Window<GShatterWindow>,
        direction: Direction,
        force_detach: boolean = false,
    ) {
        const leaf = side.inner;

        if (leaf.windows.length === 1) {
            this.toggle_stacking();
            this.follow(focused);
            return;
        }

        // Only a window that leaves the stack makes the tree hold more than one leaf
        if (Tabs.move_in_stack(this.forest, fork, is_left, focused.handle, direction, force_detach)) {
            Trees.unsmart(this.forest, fork);
            this.tile(fork, fork.area);
            this.follow(focused);
        }

        this.dissolve_single_stack(leaf);
    }

    /** Shows the overlay on a window once it has moved there, and focuses it */
    private follow(window: Window<GShatterWindow>) {
        this.main_loop.later(() => {
            this.overlay.place(window.handle.frame());
            window.handle.request_activate(false);
        });
    }

    private fetch_mode(
        win: Window<GShatterWindow>,
        ignore_focus: boolean = false,
    ): Result<Window<GShatterWindow>, string> {
        if (ignore_focus) return Err('ignoring focus');

        return this.windows.attach_target(win, this.focus_history, this.rules, window => this.forest.is_tiled(window));
    }
}
