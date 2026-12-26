import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Desktop } from './desktop.js';
import type { TestWindow } from './window.js';

/**
 * How far a window may be from its exact place on another monitor.
 *
 * Splits snap to a grid of 32 pixels, and tab bars don't grow with the monitor.
 */
const TOLERANCE = 32;

/** The windows that are tiled together on a monitor and workspace. */
export interface Layout {
    windows: [TestWindow, ...TestWindow[]];
    monitor: number;
    workspace: number;
    area: Mtk.Rectangle;
    tiles: Mtk.Rectangle[];
}

/** Remembers how windows are tiled, to compare it with what becomes of them on another monitor. */
export function remember_layout(...windows: Layout['windows']): Layout {
    const [{ monitor, workspace }] = windows;
    const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
    return { windows, monitor, workspace, area, tiles: windows.map(window => window.tile) };
}

/** Where a tile belongs if its layout is scaled to another area. */
function scale(tile: Mtk.Rectangle, from: Mtk.Rectangle, to: Mtk.Rectangle): Mtk.Rectangle {
    const [scale_x, scale_y] = [to.width / from.width, to.height / from.height];
    return new Mtk.Rectangle({
        x: Math.round(to.x + (tile.x - from.x) * scale_x),
        y: Math.round(to.y + (tile.y - from.y) * scale_y),
        width: Math.round(tile.width * scale_x),
        height: Math.round(tile.height * scale_y),
    });
}

/** Checks that windows are still together, with the same splits, ratios and order. */
export function expect_same_layout(desktop: Desktop, { windows, area, tiles }: Layout) {
    const [{ monitor, workspace, name }] = windows;
    const new_area = Main.layoutManager.getWorkAreaForMonitor(monitor);
    windows.forEach((window, i) => {
        const wanted = scale(tiles[i]!, area, new_area);
        const { tile } = window;
        const kept = [
            tile.x - wanted.x,
            tile.y - wanted.y,
            tile.width - wanted.width,
            tile.height - wanted.height,
        ].every(difference => Math.abs(difference) <= TOLERANCE);
        const together = window.monitor === monitor && window.workspace === workspace;
        desktop.expect(together, `Isn't on the monitor and workspace of ${name} any more: ${window.summary}`);
        const place = `${wanted.x},${wanted.y} ${wanted.width}x${wanted.height}`;
        desktop.expect(kept, `Belongs at ${place}: ${window.summary}`);
    });
}

/** Checks that windows also stayed on their monitor and workspace. */
export function expect_undisturbed(desktop: Desktop, layout: Layout) {
    const [first] = layout.windows;
    const stayed = first.monitor === layout.monitor && first.workspace === layout.workspace;
    const place = `monitor ${layout.monitor}, workspace ${layout.workspace}`;
    desktop.expect(stayed, `Was on ${place}, now on monitor ${first.monitor}: ${first.summary}`);
    expect_same_layout(desktop, layout);
}

/** Checks that each layout has a workspace of its own. */
export function expect_own_workspaces(desktop: Desktop, layouts: Layout[]) {
    const places = layouts.map(({ windows: [window] }) => `${window.monitor}/${window.workspace}`);
    desktop.expect(new Set(places).size === layouts.length, `Layouts share a workspace:\n${desktop.describe()}`);
}
