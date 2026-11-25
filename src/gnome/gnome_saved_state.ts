import Mtk from 'gi://Mtk';

import type { Ext } from '../extension.js';
import type { GShatterWindow } from './g_shatter_window.js';

import { type SavedDisplays, type SavedRect, type SavedState, prune, saved_state } from '../core/saved_state.js';

const to_saved = (rect: Mtk.Rectangle): SavedRect => [rect.x, rect.y, rect.width, rect.height];
const from_saved = ([x, y, width, height]: SavedRect) => new Mtk.Rectangle({ x, y, width, height });

/** What the user arranged, to keep while the screen is locked */
export function save_state(ext: Ext): SavedState {
    const [trees, places] = ext.gnome_forest?.save() ?? [[], []];

    const with_flag = (flag: (win: GShatterWindow) => boolean) =>
        [...ext.windows.values()].filter(flag).map(win => win.entity);
    const snapped = [...ext.snapped];

    const [primary, monitors] = ext.displays;
    const displays: SavedDisplays = [primary, []];
    for (const [id, { area, ws }] of monitors) displays[1].push([id, { area: to_saved(area), ws: to_saved(ws) }]);

    return saved_state(
        trees,
        places,
        with_flag(w => w.floating),
        with_flag(w => w.force_tile),
        snapped,
        displays,
    );
}

/** Puts back what the user arranged before the screen locked, once the open windows are known */
export function restore_state(ext: Ext, state: SavedState) {
    const window_of = (id: WindowId) => ext.windows.get(id) ?? null;

    for (const win of state.floating.map(window_of)) if (win) win.floating = true;
    for (const win of state.force_tiled.map(window_of)) if (win) win.force_tile = true;
    for (const win of state.snapped.map(window_of)) if (win) ext.snapped.add(win.entity);

    const [primary, monitors] = state.displays;
    ext.displays = [
        primary,
        new Map(monitors.map(([id, { area, ws }]) => [id, { area: from_saved(area), ws: from_saved(ws) }])),
    ];

    const { trees, places } = prune(state, id => {
        const win = window_of(id);
        return win !== null && !win.meta.minimized && win.is_tilable();
    });
    ext.gnome_auto_tiling.restore(gnome_forest => gnome_forest.rebuild(trees, places, window_of));
}
