import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { Movement } from '../../core/geometry/movement.js';
import type { Grab, Target } from '../../core/windows/grab.js';
import type { Window } from '../../core/windows/window.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { ShellSignals } from '../common/shell_signals.js';
import type { MutterDesktop } from '../desktop/mutter_desktop.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeGrid } from '../tiler/gnome_grid.js';
import type { GnomeOverlay } from '../tiler/gnome_overlay.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GnomeDrop } from '../tree/gnome_drop.js';
import type { GnomeLayout } from '../tree/gnome_layout.js';
import type { GnomeFocus } from './gnome_focus.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MutterWindow } from './mutter_window.js';

import { here, placement } from '../../core/desktop/desktop.js';
import * as geom from '../../core/geometry/geom.js';
import { movement_is_valid } from '../../core/geometry/movement.js';
import { Direction } from '../../core/tree/placement.js';
import { GrabKind } from '../../core/windows/grab.js';
import * as lib from '../common/lib.js';
import { Log } from '../common/log.js';
import * as stack from '../tree/gnome_tab_bar.js';

const { overview } = Main;

/**
 * Connects GNOME's grabs of windows to the Grab service: it tells the service what happens, finds
 * what's around the window, and carries out what the service decides, through the auto-tiler.
 */
export class GnomeGrab {
    /** The timer that previews where a dragged window would go */
    private preview_timer: SignalID | null = null;

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly signals: ShellSignals,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<MutterWindow>,
        private readonly sizes: LayoutSizes,
        private readonly overlay: GnomeOverlay,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
        private readonly gnome_focus: GnomeFocus,
        private readonly gnome_grid: GnomeGrid,
        private readonly gnome_drop: GnomeDrop,
        private readonly grab: Grab,
    ) {}

    /** Connects to the signals of grabs, in the display and in the overview */
    attach() {
        const display = global.display;

        this.signals.connect(display, () =>
            display.connect('grab-op-begin', (_display, win, op) => {
                this.started(win, op);
            }),
        );

        this.signals.connect(display, () =>
            display.connect('grab-op-end', (_display, win, op) => {
                this.main_loop.later(() => this.ended(win, op));
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('window-drag-begin', (_, win) => {
                this.started(win, 1);
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('window-drag-end', (_, win) => {
                this.main_loop.later(() => this.ended(win));
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('window-drag-cancelled', () => {
                this.cancel();
            }),
        );
    }

    /** Lets go of the grab when its window is maximized while auto-tiling, or minimized */
    listen() {
        const events = this.gnome_windows.events;
        events.on('maximized', () => {
            if (this.gnome_auto_tiling.gnome_forest) this.cancel();
        });
        events.on('minimized', () => this.cancel());
    }

    /** Ends the grab, if there is one, without dropping its window */
    cancel() {
        if (this.preview_timer !== null) {
            this.overlay.hide();
            GLib.source_remove(this.preview_timer);
            this.preview_timer = null;
        }

        const grabbed = this.grab.window;
        if (grabbed !== null) {
            const window = this.windows.get(grabbed);
            if (window) this.gnome_windows.size_signals_unblock(window);
        }

        this.grab.cancel();
    }

    private started(meta: Meta.Window | null, op: number) {
        if (!meta) return;

        const win = this.gnome_windows.get_window(meta);
        if (!win) return;

        win.handle.grab = true;
        if (!win.is_tilable(this.rules)) return;

        this.cancel();

        const kind = lib.is_resize_op(op)
            ? GrabKind.Resize
            : lib.is_keyboard_op(op)
              ? GrabKind.KeyboardMove
              : GrabKind.Move;
        const preview = this.grab.start(win.handle, kind, overview.visible);

        this.gnome_windows.size_signals_block(win);

        if (!preview) return;

        const workspace = this.desktop.active_workspace();
        this.preview_timer = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => this.preview(win, workspace));
    }

    /** Shows where the dragged window would go, while it's still being dragged */
    private preview(win: Window<MutterWindow>, workspace: WorkspaceID): boolean {
        this.overlay.hide();

        const gnome_forest = this.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest || this.grab.window !== win.entity) {
            this.preview_timer = null;
            return GLib.SOURCE_REMOVE;
        }

        const [cursor, monitor] = this.desktop.pointer();

        // The tiled window under the pointer, or else the window's sibling in its branch
        let attach_to: Window<MutterWindow> | null = null;
        for (const found of this.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && gnome_forest.forest.is_tiled(found.entity)) {
                attach_to = found;
                break;
            }
        }

        const branch = gnome_forest.forest.branch_of(win.entity);
        if (!branch) return GLib.SOURCE_CONTINUE;

        if (attach_to === null) {
            const left = branch.left.lone_window();
            const right = branch.right?.lone_window() ?? null;
            if (left !== null && right !== null) {
                attach_to = this.windows.get(left === win.entity ? right : left) ?? null;
            }
        }

        const empty_area =
            gnome_forest.largest_on_workspace(monitor, workspace) === null
                ? this.sizes.outer_area(this.desktop.work_area(monitor))
                : null;

        const target: Target | null = attach_to && {
            frame: attach_to.handle.meta.get_frame_rect(),
            sibling: gnome_forest.forest.siblings(win.entity, attach_to.entity) !== null,
            branch_area: branch.area,
            in_stack: gnome_forest.forest.stack_of(win.entity) !== null,
        };

        const area = this.grab.overlay_for(
            [cursor.x, cursor.y],
            empty_area,
            target,
            this.settings.get_stacking_with_mouse(),
        );

        if (area) {
            this.overlay.place(area);
            this.overlay.show();
        }

        return GLib.SOURCE_CONTINUE;
    }

    private ended(meta: Meta.Window, op?: number) {
        const win = this.gnome_windows.get_window(meta);

        if (win !== null) {
            win.handle.grab = false;
        }

        if (win !== null && win.is_tilable(this.rules)) this.drop(win, op);

        this.cancel();
    }

    /** Carries out what dropping the window means */
    private drop(win: Window<MutterWindow>, op?: number) {
        const gnome_forest = this.gnome_auto_tiling.gnome_forest;

        this.gnome_windows.size_signals_unblock(win);

        const pointer = lib.cursor_rect();
        const monitor = placement(
            this.gnome_auto_tiling.gnome_forest?.forest.branch_of(win.entity) ?? null,
            win.handle,
        )[0];

        const outcome = this.grab.end(win.handle, {
            kind: op === undefined ? GrabKind.Overview : lib.is_resize_op(op) ? GrabKind.Resize : GrabKind.Move,
            minimized: win.handle.meta.minimized,
            maximized: win.handle.is_maximized(),
            tiling: gnome_forest !== null,
            tiled: gnome_forest?.forest.is_tiled(win.entity) ?? false,
            other_monitor: monitor !== win.handle.monitor_id(),
            pointer_in_work_area: win.handle.meta.get_work_area_for_monitor(monitor).contains_rect(pointer),
            pointer: [pointer.x, pointer.y],
            snap_to_grid: this.settings.get_snap_to_grid(),
        });

        switch (outcome.kind) {
            case 'none':
                break;
            case 'not_grabbed':
                Log.error(`grabbed entity is not the same as the one that was dropped`);
                break;
            case 'minimized':
                this.gnome_windows.on_minimize(win);
                break;
            case 'reflow':
                gnome_forest?.reflow(win.entity);
                break;
            case 'drop':
                if (gnome_forest) this.gnome_drop.on_drop(gnome_forest, win, outcome.other_monitor);
                break;
            case 'resize':
                this.resize(win, outcome.movement);
                break;
            case 'snap':
                this.gnome_grid.snap(win);
                break;
        }
    }

    /** Resizes the window's tree, as the window was resized by `movement` */
    private resize(win: Window<MutterWindow>, movement: Movement) {
        const gnome_forest = this.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) return;

        const branch = gnome_forest.forest.branch_of(win.entity);
        if (!branch) {
            Log.error(`no branch entity found`);
            return;
        }

        const crect = win.handle.rect();
        if (gnome_forest.forest.stack_of(win.entity) !== null) {
            const tab_dimension = this.sizes.scale * stack.TAB_HEIGHT_UNSCALED;
            crect.height += tab_dimension;
            crect.y -= tab_dimension;
        }

        const top_level = gnome_forest.forest.find_toplevel(here(this.desktop));
        if (top_level) geom.clamp(crect, top_level.area);

        const valid = movement_is_valid(movement, win.handle.rect(), side => {
            const neighbour = this.gnome_focus.toward(
                side === geom.Side.TOP
                    ? Direction.Up
                    : side === geom.Side.BOTTOM
                      ? Direction.Down
                      : side === geom.Side.RIGHT
                        ? Direction.Right
                        : Direction.Left,
                win,
            );
            return neighbour?.handle.rect() ?? null;
        });

        if (valid) {
            this.gnome_layout.resize(gnome_forest.forest, branch, win.entity, movement, crect);
            this.gnome_layout.arrange(gnome_forest.forest);
        } else {
            this.gnome_layout.tile(gnome_forest.forest, branch, branch.area);
        }
    }
}
