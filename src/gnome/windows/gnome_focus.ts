import type { Window } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GShatterWindow } from './g_shatter_window.js';
import type { GnomeWindows } from './gnome_windows.js';

import { Direction } from '../../core/tree/placement.js';

export class GnomeFocus {
    constructor(
        private readonly windows: Windows<GShatterWindow>,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
    ) {}

    toward(direction: Direction, window: Window<GShatterWindow> | null = null): Window<GShatterWindow> | null {
        const from = window ?? this.gnome_windows.get_focused_window();
        if (!from) return null;

        return this.windows.nearest_toward(from, direction, this.gnome_windows.active_window_list());
    }

    focus(direction: Direction) {
        if (direction === Direction.Left || direction === Direction.Right) {
            if (this.focus_tab(direction === Direction.Right)) return;
        }

        this.toward(direction)?.handle.request_activate();
    }

    private focus_tab(to_right: boolean): boolean {
        if (!this.gnome_auto_tiling.gnome_forest) return false;

        const focused = this.gnome_windows.get_focused_window();
        const leaf = focused
            ? this.gnome_auto_tiling.gnome_forest.forest.stack_of(focused.handle)?.[1].inner
            : undefined;
        if (!leaf) return false;

        const view = leaf.bar;
        if (!view) return false;

        const next = leaf.tab_beside(to_right);
        if (next === null) return false;

        view.activate(next.id);
        const window = this.windows.get(next.id);
        if (!window) return false;

        window.handle.request_activate();
        return true;
    }
}
