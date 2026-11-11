import type { Window } from '../core/window.js';
import type { Windows } from '../core/windows.js';
import type { GnomeAutoTiling } from './gnome_auto_tiling.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MutterWindow } from './mutter_window.js';

import { tab_beside } from '../core/leaf.js';
import { Direction } from '../core/placement.js';

/**
 * Moves the keyboard focus: to the window nearest in a direction, as {@link Windows.nearest_toward}
 * finds it among the windows on the active workspace, or first to the tab beside the active one, when
 * the focused window is in a stack.
 */
export class GnomeFocus {
    constructor(
        private readonly windows: Windows<MutterWindow>,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
    ) {}

    /** The window nearest to `window`, or to the focused one, in a direction */
    toward(direction: Direction, window: Window<MutterWindow> | null = null): Window<MutterWindow> | null {
        const from = window ?? this.gnome_windows.get_focused_window();
        if (!from) return null;

        return this.windows.nearest_toward(from, direction, this.gnome_windows.active_window_list());
    }

    /**
     * Focuses the window nearest in a direction. Left and right first go to the tab beside the active
     * one, while there is one.
     */
    focus(direction: Direction) {
        if (direction === Direction.Left || direction === Direction.Right) {
            if (this.focus_tab(direction === Direction.Right)) return;
        }

        this.toward(direction)?.handle.request_activate();
    }

    /** Focuses the tab beside the active one in the focused window's stack, and says whether there was one */
    private focus_tab(to_right: boolean): boolean {
        if (!this.gnome_auto_tiling.gnome_forest) return false;

        const focused = this.gnome_windows.get_focused_window();
        const leaf = focused
            ? this.gnome_auto_tiling.gnome_forest.forest.stack_of(focused.entity)?.[1].inner
            : undefined;
        if (!leaf) return false;

        const view = this.gnome_auto_tiling.gnome_forest.forest.view_of(leaf);
        if (!view) return false;

        const next = tab_beside(leaf, to_right);
        if (next === null) return false;

        view.activate(next);
        const window = this.windows.get(next);
        if (!window) return false;

        window.handle.request_activate();
        return true;
    }
}
