import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Grab, Target } from '../core/grab.js';
import type { EdgeSide, Movement } from '../core/movement.js';
import type { Signals } from '../core/signals.js';
import type { Entity } from '../ecs.js';
import type { Ext } from '../extension.js';
import type { MutterWindow } from './mutter_window.js';

import * as geom from '../core/geom.js';
import { GrabKind } from '../core/grab.js';
import { movement_is_valid } from '../core/movement.js';
import * as lib from '../lib.js';
import { Log } from '../log.js';
import * as node from '../node.js';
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
        private readonly grab: Grab<Entity>,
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
                ext.register_fn(() => this.ended(win, op));
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-begin', (_, win) => {
                this.started(win, 1);
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-end', (_, win) => {
                ext.register_fn(() => this.ended(win));
            }),
        );

        signals.connect(overview, () =>
            overview.connect('window-drag-cancelled', () => {
                this.cancel();
            }),
        );
    }

    /** Ends the grab, if there is one, without dropping its window */
    cancel() {
        const { ext } = this;

        if (this.preview_timer !== null) {
            ext.overlay.visible = false;
            GLib.source_remove(this.preview_timer);
            this.preview_timer = null;
        }

        const grabbed = this.grab.window;
        if (grabbed !== null) {
            const window = ext.windows.get(grabbed);
            if (window) ext.size_signals_unblock(window);
        }

        this.grab.cancel();
    }

    private started(meta: Meta.Window | null, op: number) {
        if (!meta) return;

        const { ext } = this;
        const win = ext.get_window(meta);
        if (!win) return;

        win.grab = true;
        if (!win.is_tilable()) return;

        this.cancel();

        const kind = lib.is_resize_op(op)
            ? GrabKind.Resize
            : lib.is_keyboard_op(op)
              ? GrabKind.KeyboardMove
              : GrabKind.Move;
        const preview = this.grab.start(win, kind, overview.visible);

        ext.size_signals_block(win);

        if (!preview) return;

        const workspace = ext.active_workspace();
        this.preview_timer = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => this.preview(win, workspace));
    }

    /** Shows where the dragged window would go, while it's still being dragged */
    private preview(win: MutterWindow, workspace: WorkspaceID): boolean {
        const { ext } = this;
        ext.overlay.visible = false;

        const at = ext.auto_tiler;
        if (!at || !this.grab.holds(win.entity)) {
            this.preview_timer = null;
            return GLib.SOURCE_REMOVE;
        }

        const [cursor, monitor] = ext.cursor_status();

        // The tiled window under the pointer, or else the window's sibling in its fork
        let attach_to: MutterWindow | null = null;
        for (const found of ext.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && at.attached.contains(found.entity)) {
                attach_to = found;
                break;
            }
        }

        const fork = at.get_parent_fork(win.entity);
        if (!fork) return GLib.SOURCE_CONTINUE;

        if (attach_to === null) {
            if (fork.left.inner.kind === node.NodeKind.WINDOW && fork.right?.inner.kind === node.NodeKind.WINDOW) {
                const attaching = fork.left.is_window(win.entity) ? fork.right.inner.entity : fork.left.inner.entity;
                attach_to = ext.windows.get(attaching);
            }
        }

        let empty_area = null;
        if (at.largest_on_workspace(ext, monitor, workspace) === null) {
            empty_area = ext.monitor_work_area(monitor);
            empty_area.x += ext.sizes.gap_outer;
            empty_area.y += ext.sizes.gap_outer;
            empty_area.width -= ext.sizes.gap_outer * 2;
            empty_area.height -= ext.sizes.gap_outer * 2;
        }

        const target: Target | null = attach_to && {
            frame: attach_to.meta.get_frame_rect(),
            sibling: at.windows_are_siblings(win.entity, attach_to.entity) !== null,
            fork_area: fork.area,
            in_stack: win.stack !== null,
        };

        const area = this.grab.overlay_for(
            [cursor.x, cursor.y],
            empty_area,
            target,
            ext.settings.get_stacking_with_mouse(),
        );

        if (area) {
            ext.set_overlay(area);
            ext.overlay.visible = true;
        }

        return GLib.SOURCE_CONTINUE;
    }

    private ended(meta: Meta.Window, op?: number) {
        const win = this.ext.get_window(meta);

        if (win !== null) {
            win.grab = false;
        }

        if (win !== null && win.is_tilable()) this.drop(win, op);

        this.cancel();
    }

    /** Carries out what dropping the window means */
    private drop(win: MutterWindow, op?: number) {
        const { ext } = this;
        const at = ext.auto_tiler;

        ext.size_signals_unblock(win);

        const pointer = lib.cursor_rect();
        const kind = op === undefined ? GrabKind.Overview : lib.is_resize_op(op) ? GrabKind.Resize : GrabKind.Move;

        // The monitor and workspace that the window was last seen on
        const seen = ext.monitors.get(win.entity);
        if (kind === GrabKind.Overview && at && !seen) return;
        const monitor = seen ? seen[0] : win.monitor_id();

        const outcome = this.grab.end(win, {
            kind,
            minimized: win.meta.minimized,
            maximized: win.is_maximized(),
            tiling: at !== null,
            tiled: at?.attached.contains(win.entity) ?? false,
            other_monitor: seen ? seen[0] !== win.monitor_id() : false,
            pointer_in_work_area: win.meta.get_work_area_for_monitor(monitor).contains_rect(pointer),
            pointer: [pointer.x, pointer.y],
            snap_to_grid: ext.settings.get_snap_to_grid(),
        });

        // A tiled window that was moved is now seen where it was dropped
        const moved = outcome.kind === 'none' || outcome.kind === 'reflow' || outcome.kind === 'drop';
        if (at && kind === GrabKind.Move && moved && !win.meta.minimized && !win.is_maximized()) {
            ext.monitors.insert(win.entity, [win.monitor_id(), win.workspace_id()]);
        }

        switch (outcome.kind) {
            case 'none':
                break;
            case 'not_grabbed':
                Log.error(`grabbed entity is not the same as the one that was dropped`);
                break;
            case 'minimized':
                ext.on_minimize(win);
                break;
            case 'reflow':
                at?.reflow(ext, win.entity);
                break;
            case 'drop':
                at?.on_drop(ext, win, outcome.other_monitor);
                break;
            case 'resize':
                this.resize(win, outcome.movement);
                break;
            case 'snap':
                ext.tiler.snap(ext, win);
                break;
        }
    }

    /** Resizes the window's tree, as the window was resized by `movement` */
    private resize(win: MutterWindow, movement: Movement) {
        const { ext } = this;
        const at = ext.auto_tiler;
        if (!at) return;

        const fork_entity = at.attached.get(win.entity);
        if (!fork_entity) {
            Log.error(`no fork entity found`);
            return;
        }

        const forest = at.forest;
        const fork = forest.forks.get(fork_entity);
        if (!fork) return;

        const crect = win.rect();
        if (win.stack !== null) {
            const tab_dimension = ext.sizes.scale * stack.TAB_HEIGHT_UNSCALED;
            crect.height += tab_dimension;
            crect.y -= tab_dimension;
        }

        const top_level = forest.find_toplevel(ext.workspace_id());
        if (top_level) geom.clamp(crect, forest.forks.get(top_level)!.area);

        const neighbour_rect = (side: EdgeSide) => ext.focus_selector.toward(ext, side, win)?.rect() ?? null;
        const valid = movement_is_valid(movement, win.rect(), neighbour_rect);

        if (valid) {
            forest.resize(ext, fork_entity, fork, win.entity, movement, crect);
            forest.arrange(ext, fork.workspace);
        } else {
            forest.tile(ext, fork, fork.area);
        }
    }
}
