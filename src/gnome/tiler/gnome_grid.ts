import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Events } from '../../core/common/events.js';
import type { Rect } from '../../core/geometry/geom.js';
import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { TilingRules, Window } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MutterDesktop } from '../desktop/mutter_desktop.js';
import type { WindowEvents } from '../windows/gnome_windows.js';
import type * as mutter from '../windows/mutter_window.js';

import { grid_cell, grid_change } from '../../core/geometry/grid.js';

/** The work area of every monitor, on the active workspace */
export function work_areas(): Array<Rect> {
    const workspace = global.workspace_manager.get_active_workspace();
    return Main.layoutManager.monitors.map((_mon, i: number) => workspace.get_work_area_for_monitor(i));
}

/** Snaps the windows that aren't tiled to the grid of their monitor, and remembers which it snapped */
export class GnomeGrid {
    /** The windows that are snapped to the grid */
    readonly snapped = new Set<WindowId>();

    constructor(
        private readonly rules: TilingRules,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<mutter.MutterWindow>,
        private readonly sizes: LayoutSizes,
    ) {}

    /** Forgets the windows that close */
    listen(events: Events<WindowEvents>) {
        events.on('destroyed', window => {
            this.snapped.delete(window.entity);
        });
    }

    /** Snaps every window that may be tiled to the grid */
    snap_all() {
        for (const window of this.windows.values()) {
            if (window.is_tilable(this.rules)) this.snap(window);
        }
    }

    snap(win: Window<mutter.MutterWindow>) {
        const cell = grid_cell(
            this.desktop.work_area(win.handle.monitor_id()),
            this.sizes.column_size,
            this.sizes.row_size,
        );
        const rect = win.handle.rect();

        win.handle.move(grid_change(rect, cell, [0, 0, 0, 0], work_areas()) ?? rect);

        this.snapped.add(win.entity);
    }
}
