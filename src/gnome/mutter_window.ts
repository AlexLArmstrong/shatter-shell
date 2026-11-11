import type { Fork } from '../core/fork.js';
import type { Rect } from '../core/geom.js';
import type { Window } from '../core/window.js';
import type { SizeLimits, WindowHandle } from '../core/window_handle.js';

import { WindowKind } from '../core/windows.js';
import * as focus from '../focus_position.js';
import * as lib from '../lib.js';
const { monitorID, workspaceID } = lib;

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Windows } from '../core/windows.js';
import type { ExtensionSettings } from '../settings.js';
import type { GnomeOverlay } from './gnome_overlay.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MainLoop } from './main_loop.js';

import { Log } from '../log.js';
import { GnomeBorder, RESTACK_STATE } from './gnome_border.js';

const wom = global.workspace_manager;

/** How long a window takes to fade in or out, in milliseconds */
const FADE_DURATION = 150;

export const window_tracker = Shell.WindowTracker.get_default();

/** What kind of window mutter says `meta` is */
export function window_kind(meta: Meta.Window): WindowKind {
    switch (meta.get_window_type()) {
        case Meta.WindowType.NORMAL:
            return WindowKind.Normal;
        case Meta.WindowType.DIALOG:
            return WindowKind.Dialog;
        case Meta.WindowType.MODAL_DIALOG:
            return WindowKind.ModalDialog;
        default:
            return WindowKind.Other;
    }
}

/** What a window's drawing needs to know about the stack it's in, which only the tree knows */
export interface StackLookup {
    /**
     * The window's stack, if it's in one with a tab bar: the height that the tab bar takes above it,
     * and whether the stack hides the window, as it isn't the active tab. It's looked up in the tree
     * whenever it's asked, so that a window that has left its stack, by whatever way, is never kept
     * hidden.
     */
    tabs_of(window: WindowId): { tab_height: number; hides: boolean } | null;
}

export class MutterWindow implements WindowHandle {
    entity: WindowId;

    /** The name of the window's app */
    private readonly name_: string;

    /** The signals connected on the window */
    signals: Array<SignalID> = [];

    /** The signals connected on the window while it's tilable, which are also in {@link signals} */
    tilable_signals: Array<SignalID> = [];

    meta: Meta.Window;
    grab: boolean = false;
    activate_after_move: boolean = false;
    was_attached_to?: [Fork, boolean | number];
    destroying: boolean = false;

    // True if this window is currently smart-gapped
    smart_gapped: boolean = false;

    /** The window's active hint */
    readonly border: GnomeBorder;

    window_app: Shell.App;

    /** The handler that hides the window's actor again when mutter shows it while its stack hides it */
    private show_watcher: [Meta.WindowActor, SignalID] | null = null;

    constructor(
        entity: WindowId,
        window: Meta.Window,
        window_app: Shell.App,
        private readonly settings: ExtensionSettings,
        private readonly windows: Windows<MutterWindow>,
        private readonly main_loop: MainLoop,
        overlay: GnomeOverlay,
        private readonly gnome_windows: GnomeWindows,
        private readonly stacks: StackLookup,
    ) {
        this.window_app = window_app;
        this.name_ = window_app.get_name().replace(/&/g, '&amp;');

        this.entity = entity;
        this.meta = window;

        this.bind_window_events();
        this.border = new GnomeBorder(this, windows, settings, overlay, gnome_windows, stacks);
    }

    /** Activates a window, and moves the mouse pointer. */
    request_activate(move_mouse: boolean = true): void {
        // Quit if window is destroying/destroyed.
        if (!this.actor_exists()) return;

        // Quit if window has override-redirect set.
        if (this.meta.is_override_redirect()) return;

        const workspace = this.meta.get_workspace() as Meta.Workspace | null;
        workspace?.activate_with_focus(this.meta, global.get_current_time());

        move_mouse =
            move_mouse
            && Main.modalCount === 0
            && this.settings.get_mouse_cursor_follows_active_window()
            && !pointer_already_on_window(this.meta)
            && pointer_in_work_area();
        if (move_mouse) {
            try {
                place_pointer_on(this.settings, this.meta);
            } catch (error) {
                Log.error(`failed to place pointer on window: ${error}`);
            }
        }
    }

    actor_exists(): boolean {
        return !this.destroying && this.meta.get_compositor_private<Meta.WindowActor | null>() !== null;
    }

    /*
     * Whether the window is drawn. These are the only methods that change the visibility or the
     * opacity of the window's actor, or fade between them, so that one set of rules applies to every
     * change. Each does nothing if the window has no actor.
     */

    private actor(): Meta.WindowActor | null {
        return this.meta.get_compositor_private<Meta.WindowActor | null>();
    }

    /**
     * Whether the window is an inactive tab of a stack, which hides it. This is worked out from the
     * tree whenever it's asked, so that a window that has left its stack, or whose stack is gone, is
     * never kept hidden, whichever way it left.
     */
    hidden_by_stack(): boolean {
        return this.stacks.tabs_of(this.entity)?.hides ?? false;
    }

    /**
     * Shows the window if it may be shown and no stack hides it, and hides it otherwise. Call this
     * whenever that may have changed, such as when the window joins or leaves a stack, or its stack
     * shows another window. It fades, unless `animate` is false.
     */
    update_visibility(animate: boolean = true) {
        if (this.hidden_by_stack()) {
            this.watch_shows();
            if (animate) this.fade_out();
            else this.hide_now();
        } else if (animate) {
            this.fade_in();
        } else {
            this.show_now();
        }
    }

    /**
     * Mutter shows every window of a workspace on entering it, and a window that is unminimized, so
     * hide the window again straight away whenever that happens while a stack hides it.
     */
    private watch_shows() {
        const actor = this.actor();
        if (!actor || this.show_watcher?.[0] === actor) return;

        this.unwatch_shows();
        this.show_watcher = [
            actor,
            actor.connect('show', () => {
                if (this.hidden_by_stack()) this.hide_now();
            }),
        ];
    }

    /** Stops hiding the window again when mutter shows it, such as when the extension is disabled */
    unwatch_shows() {
        if (!this.show_watcher) return;

        const [actor, signal] = this.show_watcher;
        // A destroyed actor has already lost its signals
        if (this.actor() === actor) actor.disconnect(signal);
        this.show_watcher = null;
    }

    /** Fades the window in */
    fade_in() {
        const actor = this.actor();
        if (!actor) return;
        if (actor.visible && actor.opacity >= 255) return;

        actor.remove_all_transitions();
        if (actor.opacity > 250) actor.opacity = 0;
        actor.show();
        actor.ease({
            opacity: 255,
            duration: FADE_DURATION * (1 - actor.opacity / 255),
            mode: Clutter.AnimationMode.EASE_OUT_QUART,
        });
    }

    /** Fades the window out, then hides it */
    fade_out() {
        const actor = this.actor();
        if (!actor?.visible) return;

        actor.remove_all_transitions();
        actor.ease({
            opacity: 0,
            duration: FADE_DURATION * (actor.opacity / 255),
            mode: Clutter.AnimationMode.EASE_IN_QUART,
            onComplete: () => {
                actor.hide();
                actor.opacity = 255;
            },
        });
    }

    /** Shows the window straight away */
    show_now() {
        const actor = this.actor();
        if (!actor) return;

        actor.remove_all_transitions();
        actor.opacity = 255;
        actor.show();
    }

    /** Hides the window straight away */
    hide_now() {
        const actor = this.actor();
        if (!actor) return;

        actor.remove_all_transitions();
        actor.hide();
        actor.opacity = 255;
    }

    /** Makes the window opaque, without changing whether it's shown */
    restore_opacity() {
        const actor = this.actor();
        if (actor) actor.opacity = 255;
    }

    /** Stops every transition on the window, such as before moving it */
    settle() {
        this.actor()?.remove_all_transitions();
    }

    bind_window_events() {
        this.signals.push(
            this.meta.connect('size-changed', () => this.window_changed()),
            this.meta.connect('position-changed', () => this.window_changed()),
            this.meta.connect('workspace-changed', () => this.workspace_changed()),
            this.meta.connect('raised', () => this.window_raised()),

            this.meta.connect('notify::resizeable', () => this.reconsider_tiling()),
            this.meta.connect('notify::skip-taskbar', () => this.reconsider_tiling()),
            this.meta.connect('notify::window-type', () => this.reconsider_tiling()),
            this.meta.connect('notify::wm-class', () => this.reconsider_tiling()),
        );
    }

    icon(size: number) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion (Inferred manually from gnome-shell code)
        let icon = this.window_app.create_icon_texture(size) as St.Icon | null;

        if (!icon) {
            icon = new St.Icon({
                icon_name: 'applications-other',
                icon_size: size,
            });
        }

        return icon;
    }

    /** Whether the window is maximized horizontally or vertically (not necessarily both). */
    is_minimized(): boolean {
        return this.meta.minimized;
    }

    is_maximized(): boolean {
        return this.meta.maximized_horizontally || this.meta.maximized_vertically;
    }

    /** Window is maximized, 0 gapped, or smart gapped */
    is_max_screen(): boolean {
        return this.is_maximized() || this.settings.get_gap_inner() === 0 || this.smart_gapped;
    }

    is_single_max_screen(): boolean {
        const display = this.meta.get_display() as Meta.Display | null;

        if (display) {
            const monitor_count = display.get_n_monitors();
            return (this.is_maximized() || this.smart_gapped) && monitor_count == 1;
        }

        return false;
    }

    /** Whether the window has been "snapped" to the left or right. */
    is_snap_edge(): boolean {
        return this.meta.maximized_vertically && !this.meta.maximized_horizontally;
    }

    /** The window's role, such as 'quake' for a drop-down terminal */
    role(): string | null {
        return this.meta.get_role();
    }

    /** The smallest and largest size that the window allows, where it says */
    size_limits(): SizeLimits {
        const [max_known, max_width, max_height] = this.meta.get_max_size();
        const [min_known, min_width, min_height] = this.meta.get_min_size();
        return {
            min: min_known ? [min_width, min_height] : null,
            max: max_known ? [max_width, max_height] : null,
        };
    }

    /** Whether the window is a normal window, rather than a dialog, menu or the like */
    is_normal(): boolean {
        return this.meta.window_type == Meta.WindowType.NORMAL;
    }

    skips_taskbar(): boolean {
        return this.meta.is_skip_taskbar();
    }

    wm_class(): string | null {
        return this.meta.get_wm_class();
    }

    is_transient(): boolean {
        return this.meta.get_transient_for() !== null;
    }

    move(rect: Rect, on_complete?: () => void) {
        if (!this.same_workspace() && this.is_maximized()) {
            return;
        }

        const max_width = this.settings.get_max_window_width();
        if (max_width > 0 && rect.width > max_width) {
            rect.x += (rect.width - max_width) / 2;
            rect.width = max_width;
        }

        const meta = this.meta;
        const actor = meta.get_compositor_private<Meta.WindowActor | null>();

        if (actor) {
            if (this.is_maximized()) {
                meta.unmaximize();
            }
            this.settle();

            this.gnome_windows.movements.set(this.entity, rect);

            const window = this.managed();
            if (window) this.gnome_windows.move_later(window, rect);
            if (on_complete) this.main_loop.later(on_complete);
            if (meta.appears_focused) {
                this.border.update_layout();
                this.gnome_windows.show_border_on_focused();
            } else {
                this.border.hide();
            }
        }
    }

    /** This window's entity, which the extension keeps once the window is created */
    private managed(): Window<MutterWindow> | undefined {
        return this.windows.get(this.entity);
    }

    name(): string {
        return this.name_;
    }

    rect(): Mtk.Rectangle {
        return this.meta.get_frame_rect();
    }

    swap(other: MutterWindow): void {
        const ar = this.rect().copy();
        const br = other.rect().copy();

        other.move(ar);
        this.move(br, () => place_pointer_on(this.settings, this.meta));
    }

    title(): string {
        const title = this.meta.get_title();
        return title ? title : this.name();
    }

    /**
     * Returns the index of the window's workspace.
     * In rare cases, this may be null and the active workspace index or 0 is used instead.
     */
    workspace_id(): WorkspaceID {
        const workspace = this.meta.get_workspace() as Meta.Workspace | null;
        const id = workspace?.index() ?? wom.get_active_workspace_index() ?? 0;
        return workspaceID(id);
    }

    monitor_id(): MonitorID {
        const id = this.meta.get_monitor();
        return monitorID(id);
    }

    same_workspace() {
        const workspace = this.meta.get_workspace() as Meta.Workspace | null;
        if (workspace) {
            const workspace_id = workspace.index();
            return workspace_id === global.workspace_manager.get_active_workspace_index();
        }
        return false;
    }

    same_monitor() {
        return this.monitor_id() === global.display.get_current_monitor();
    }

    was_tilable: boolean = false;
    /** Looks again at whether the window may be tiled, as something about it changed */
    private reconsider_tiling() {
        const managed = this.managed();
        if (managed) this.gnome_windows.reconsider(managed);
    }

    private window_changed() {
        this.border.update_layout();
        this.gnome_windows.show_border_on_focused();
    }

    private window_raised() {
        this.border.restack(RESTACK_STATE.RAISED);
        this.gnome_windows.show_border_on_focused();
    }

    private workspace_changed() {
        this.border.restack(RESTACK_STATE.WORKSPACE_CHANGED);
    }
}

function pointer_in_work_area(): boolean {
    const cursor = lib.cursor_rect();
    const indice = global.display.get_current_monitor();
    const mon = global.display.get_workspace_manager().get_active_workspace().get_work_area_for_monitor(indice);
    return cursor.overlap(mon);
}

function place_pointer_on(settings: ExtensionSettings, win: Meta.Window) {
    const rect = win.get_frame_rect();
    let x = rect.x;
    let y = rect.y;

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const keys = Object.keys(focus.FocusPosition) as (keyof typeof focus.FocusPosition)[];
    const key = keys[settings.get_mouse_cursor_focus_location()]!;
    const pointer_position_ = focus.FocusPosition[key];

    switch (pointer_position_) {
        case focus.FocusPosition.TopLeft:
            x += 8;
            y += 8;
            break;
        case focus.FocusPosition.BottomLeft:
            x += 8;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.TopRight:
            x += rect.width - 16;
            y += 8;
            break;
        case focus.FocusPosition.BottomRight:
            x += rect.width - 16;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.Center:
            x += rect.width / 2 + 8;
            y += rect.height / 2 + 8;
            break;
        default:
            x += 8;
            y += 8;
    }

    global.stage.get_context().get_backend().get_default_seat().warp_pointer(x, y);
}

function pointer_already_on_window(meta: Meta.Window): boolean {
    const cursor = lib.cursor_rect();

    return cursor.overlap(meta.get_frame_rect());
}
