import type { EdgeSide } from './core/movement.js';
import type { Window } from './core/window.js';
import type { Ext } from './extension.js';
import type { MutterWindow } from './gnome/mutter_window.js';

import * as Geom from './core/geom.js';

export enum FocusPosition {
    TopLeft = 'Top Left',
    TopRight = 'Top Right',
    BottomLeft = 'Bottom Left',
    BottomRight = 'Bottom Right',
    Center = 'Center',
}

export class FocusSelector {
    select(
        ext: Ext,
        direction: (a: Window<MutterWindow>, b: Array<Window<MutterWindow>>) => Array<Window<MutterWindow>>,
        window: Window<MutterWindow> | null,
    ): Window<MutterWindow> | null {
        window = window ?? ext.gnome_windows.get_focused_window();
        if (window) {
            const window_list = ext.gnome_windows.active_window_list();
            return select(direction, window, window_list);
        }

        return null;
    }

    down(ext: Ext, window: Window<MutterWindow> | null): Window<MutterWindow> | null {
        return this.select(ext, window_down, window);
    }

    left(ext: Ext, window: Window<MutterWindow> | null): Window<MutterWindow> | null {
        return this.select(ext, window_left, window);
    }

    right(ext: Ext, window: Window<MutterWindow> | null): Window<MutterWindow> | null {
        return this.select(ext, window_right, window);
    }

    up(ext: Ext, window: Window<MutterWindow> | null): Window<MutterWindow> | null {
        return this.select(ext, window_up, window);
    }

    /**
     * The window on a side of `window`.
     *
     * Temporary: movement_is_valid asks by side while the focus code names its directions as methods.
     * This bridges the two until the focus code takes the direction as a value.
     */
    toward(ext: Ext, side: EdgeSide, window: Window<MutterWindow> | null): Window<MutterWindow> | null {
        switch (side) {
            case Geom.Side.TOP:
                return this.up(ext, window);
            case Geom.Side.BOTTOM:
                return this.down(ext, window);
            case Geom.Side.LEFT:
                return this.left(ext, window);
            case Geom.Side.RIGHT:
                return this.right(ext, window);
        }
    }
}

function select(
    windows: (a: Window<MutterWindow>, b: Array<Window<MutterWindow>>) => Array<Window<MutterWindow>>,
    focused: Window<MutterWindow>,
    window_list: Array<Window<MutterWindow>>,
): Window<MutterWindow> | null {
    const array = windows(focused, window_list);
    return array.length ? array[0]! : null;
}

function window_down(focused: Window<MutterWindow>, windows: Array<Window<MutterWindow>>) {
    return windows
        .filter(
            win =>
                !win.handle.meta.minimized
                && win.handle.meta.get_frame_rect().y > focused.handle.meta.get_frame_rect().y,
        )
        .sort(
            (a, b) =>
                Geom.downward_distance(a.handle.meta, focused.handle.meta)
                - Geom.downward_distance(b.handle.meta, focused.handle.meta),
        );
}

function window_left(focused: Window<MutterWindow>, windows: Array<Window<MutterWindow>>) {
    return windows
        .filter(
            win =>
                !win.handle.meta.minimized
                && win.handle.meta.get_frame_rect().x < focused.handle.meta.get_frame_rect().x,
        )
        .sort(
            (a, b) =>
                Geom.leftward_distance(a.handle.meta, focused.handle.meta)
                - Geom.leftward_distance(b.handle.meta, focused.handle.meta),
        );
}

function window_right(focused: Window<MutterWindow>, windows: Array<Window<MutterWindow>>) {
    return windows
        .filter(
            win =>
                !win.handle.meta.minimized
                && win.handle.meta.get_frame_rect().x > focused.handle.meta.get_frame_rect().x,
        )
        .sort(
            (a, b) =>
                Geom.rightward_distance(a.handle.meta, focused.handle.meta)
                - Geom.rightward_distance(b.handle.meta, focused.handle.meta),
        );
}

function window_up(focused: Window<MutterWindow>, windows: Array<Window<MutterWindow>>) {
    return windows
        .filter(
            win =>
                !win.handle.meta.minimized
                && win.handle.meta.get_frame_rect().y < focused.handle.meta.get_frame_rect().y,
        )
        .sort(
            (a, b) =>
                Geom.upward_distance(a.handle.meta, focused.handle.meta)
                - Geom.upward_distance(b.handle.meta, focused.handle.meta),
        );
}
