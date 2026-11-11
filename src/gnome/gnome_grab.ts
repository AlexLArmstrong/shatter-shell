import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Grab, Target } from '../core/grab.js';
import type { Movement } from '../core/movement.js';
import type { Signals } from '../core/signals.js';
import type { Window } from '../core/window.js';
import type { Ext } from '../extension.js';
import type { MutterWindow } from './mutter_window.js';

import { here, placement } from '../core/desktop.js';
import * as geom from '../core/geom.js';
import { GrabKind } from '../core/grab.js';
import { movement_is_valid } from '../core/movement.js';
import { Direction } from '../core/placement.js';
import * as lib from '../lib.js';
import { Log } from '../log.js';
import * as stack from '../stack.js';

const { overview } = Main;

/**
 * Connects GNOME's grabs of windows to the Grab service: it tells the service what happens, finds
 * what's around the window, and carries out what the service decides. It works on the tree through
 * Ext until the tree has its own service.
 */
export class GnomeGrab {
    /** The timer that previews where a dragged window would go */
    private preview_timer: SignalID | null = null;

    constructor(
        private readonly ext: Ext,
        private readonly grab: Grab,
    ) {}

    /** Connects to the signals of grabs, in the display and in the overview */
    attach(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        const { ext } = this;
        const display = global.display;

        signals.connect(display, () =>
            display.connect('grab-op-begin', (_display, win, op) => {
                this.started(win, op);
            }),
        );

        signals.connect(display, () =>
            display.connect('grab-op-end', (_display, win, op) => {
                ext.main_loop.later(() => this.ended(win, op));
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-begin', (_, win) => {
                this.started(win, 1);
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-end', (_, win) => {
                ext.main_loop.later(() => this.ended(win));
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-cancelled', () => {
                this.cancel();
            }),
        );
    }

    /** Ends the grab, if there is one, without dropping its window */
    /** Lets go of the grab when its window is maximized while auto-tiling, or minimized */
    listen() {
        const events = this.ext.gnome_windows.events;
        events.on('maximized', () => {
            if (this.ext.gnome_auto_tiling.gnome_forest) this.cancel();
        });
        events.on('minimized', () => this.cancel());
    }

    cancel() {
        const { ext } = this;

        if (this.preview_timer !== null) {
            ext.overlay.hide();
            GLib.source_remove(this.preview_timer);
            this.preview_timer = null;
        }

        const grabbed = this.grab.window;
        if (grabbed !== null) {
            const window = ext.windows.get(grabbed);
            if (window) ext.gnome_windows.size_signals_unblock(window);
        }

        this.grab.cancel();
    }

    private started(meta: Meta.Window | null, op: number) {
        if (!meta) return;

        const { ext } = this;
        const win = ext.gnome_windows.get_window(meta);
        if (!win) return;

        win.handle.grab = true;
        if (!win.is_tilable(ext.rules)) return;

        this.cancel();

        const kind = lib.is_resize_op(op)
            ? GrabKind.Resize
            : lib.is_keyboard_op(op)
              ? GrabKind.KeyboardMove
              : GrabKind.Move;
        const preview = this.grab.start(win.handle, kind, overview.visible);

        ext.gnome_windows.size_signals_block(win);

        if (!preview) return;

        const workspace = ext.desktop.active_workspace();
        this.preview_timer = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => this.preview(win, workspace));
    }

    /** Shows where the dragged window would go, while it's still being dragged */
    private preview(win: Window<MutterWindow>, workspace: WorkspaceID): boolean {
        const { ext } = this;
        ext.overlay.hide();

        const gnome_forest = ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest || this.grab.window !== win.entity) {
            this.preview_timer = null;
            return GLib.SOURCE_REMOVE;
        }

        const [cursor, monitor] = ext.desktop.pointer();

        // The tiled window under the pointer, or else the window's sibling in its fork
        let attach_to: Window<MutterWindow> | null = null;
        for (const found of ext.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && gnome_forest.forest.is_tiled(found.entity)) {
                attach_to = found;
                break;
            }
        }

        const fork = gnome_forest.forest.fork_of(win.entity);
        if (!fork) return GLib.SOURCE_CONTINUE;

        if (attach_to === null) {
            const left = fork.left.lone_window();
            const right = fork.right?.lone_window() ?? null;
            if (left !== null && right !== null) {
                attach_to = ext.windows.get(left === win.entity ? right : left) ?? null;
            }
        }

        const empty_area =
            gnome_forest.largest_on_workspace(monitor, workspace) === null
                ? ext.sizes.outer_area(ext.desktop.work_area(monitor))
                : null;

        const target: Target | null = attach_to && {
            frame: attach_to.handle.meta.get_frame_rect(),
            sibling: gnome_forest.forest.siblings(win.entity, attach_to.entity) !== null,
            fork_area: fork.area,
            in_stack: win.handle.stack !== null,
        };

        const area = this.grab.overlay_for(
            [cursor.x, cursor.y],
            empty_area,
            target,
            ext.settings.get_stacking_with_mouse(),
        );

        if (area) {
            ext.overlay.place(area);
            ext.overlay.show();
        }

        return GLib.SOURCE_CONTINUE;
    }

    private ended(meta: Meta.Window, op?: number) {
        const win = this.ext.gnome_windows.get_window(meta);

        if (win !== null) {
            win.handle.grab = false;
        }

        if (win !== null && win.is_tilable(this.ext.rules)) this.drop(win, op);

        this.cancel();
    }

    /** Carries out what dropping the window means */
    private drop(win: Window<MutterWindow>, op?: number) {
        const { ext } = this;
        const gnome_forest = ext.gnome_auto_tiling.gnome_forest;

        ext.gnome_windows.size_signals_unblock(win);

        const pointer = lib.cursor_rect();
        const monitor = placement(
            ext.gnome_auto_tiling.gnome_forest?.forest.fork_of(win.entity) ?? null,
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
            snap_to_grid: ext.settings.get_snap_to_grid(),
        });

        switch (outcome.kind) {
            case 'none':
                break;
            case 'not_grabbed':
                Log.error(`grabbed entity is not the same as the one that was dropped`);
                break;
            case 'minimized':
                ext.gnome_windows.on_minimize(win);
                break;
            case 'reflow':
                gnome_forest?.reflow(win.entity);
                break;
            case 'drop':
                gnome_forest?.on_drop(win, outcome.other_monitor);
                break;
            case 'resize':
                this.resize(win, outcome.movement);
                break;
            case 'snap':
                ext.gnome_tiling_mode.snap(win);
                break;
        }
    }

    /** Resizes the window's tree, as the window was resized by `movement` */
    private resize(win: Window<MutterWindow>, movement: Movement) {
        const { ext } = this;
        const gnome_forest = ext.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) return;

        const fork = gnome_forest.forest.fork_of(win.entity);
        if (!fork) {
            Log.error(`no fork entity found`);
            return;
        }

        const crect = win.handle.rect();
        if (win.handle.stack !== null) {
            const tab_dimension = ext.sizes.scale * stack.TAB_HEIGHT_UNSCALED;
            crect.height += tab_dimension;
            crect.y -= tab_dimension;
        }

        const top_level = gnome_forest.forest.find_toplevel(here(ext.desktop));
        if (top_level) geom.clamp(crect, top_level.area);

        const valid = movement_is_valid(movement, win.handle.rect(), side => {
            const neighbour = ext.gnome_focus.toward(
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
            ext.gnome_layout.resize(gnome_forest.forest, fork, win.entity, movement, crect);
            ext.gnome_layout.arrange(gnome_forest.forest);
        } else {
            ext.gnome_layout.tile(gnome_forest.forest, fork, fork.area);
        }
    }
}
