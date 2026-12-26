import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { TestWindow } from './window.js';

import { tab_bar_height } from './actors.js';
import { ExtensionSettings } from './settings.js';

/**
 * Finds windows that are hidden or drawn although they shouldn't be, see issue #95.
 *
 * Only an inactive tab may be hidden on its own workspace. It has the same frame as the active one,
 * unless that is fullscreen or maximized.
 */
export function find_ghosts(windows: TestWindow[]): string[] {
    const active = global.workspace_manager.get_active_workspace_index();
    const ghosts: string[] = [];
    for (const window of windows) {
        if (window.meta.minimized) continue;

        if (window.workspace !== active) {
            if (window.visible)
                ghosts.push(`Drawn on workspace ${active}, but belongs to another one: ${window.summary}`);
        } else if (!window.visible) {
            const active_tab = windows.find(
                other =>
                    other.visible
                    && other.workspace === active
                    && (other.frame.equal(window.frame) || (other.monitor === window.monitor && other.covers_monitor)),
            );
            if (window.focused) ghosts.push(`Has the focus, but can't be seen: ${window.summary}`);
            else if (!active_tab) ghosts.push(`Hidden, but isn't an inactive tab: ${window.summary}`);
        }
    }
    return ghosts;
}

/** Pixels in one unit of the gap settings. */
const GAP_UNIT = 4;
/** The gaps that tests start with. As the outer one is half as large, tiles fill the monitor exactly. */
export const GAP_INNER = 4;
export const GAP_OUTER = 2;

/** The part of a monitor that its tiles fill. */
export function tiling_area(monitor: number): Mtk.Rectangle {
    const settings = new ExtensionSettings();
    const margin = (settings.get_gap_outer() - settings.get_gap_inner() / 2) * GAP_UNIT;
    return grow(Main.layoutManager.getWorkAreaForMonitor(monitor), -margin);
}

/** The place that a window takes, with its tab bar and half of the gaps around it. */
export function tile_of(window: TestWindow): Mtk.Rectangle {
    const { x, y, width, height } = window.frame;
    const top = tab_bar_height(window);
    const half_gap = (new ExtensionSettings().get_gap_inner() / 2) * GAP_UNIT;
    return grow(new Mtk.Rectangle({ x, y: y - top, width, height: height + top }), half_gap);
}

function grow({ x, y, width, height }: Mtk.Rectangle, margin: number): Mtk.Rectangle {
    return new Mtk.Rectangle({
        x: x - margin,
        y: y - margin,
        width: width + 2 * margin,
        height: height + 2 * margin,
    });
}

/**
 * Checks that the windows, all on this monitor, are tiled: they fill it, and don't overlap.
 *
 * Windows with the same frame are the tabs of one stack.
 */
export function tiling_problems(windows: TestWindow[], monitor: number): string[] {
    const area = tiling_area(monitor);
    const tiles = windows
        .filter(window => windows.find(other => other.frame.equal(window.frame)) === window)
        .map(tile_of);
    const covered = tiles.reduce((sum, { width, height }) => sum + width * height, 0);
    const inside = tiles.every(tile => area.contains_rect(tile));
    const overlap = tiles.some((tile, i) => tiles.slice(i + 1).some(other => tile.overlap(other)));
    if (inside && !overlap && covered === area.width * area.height) return [];

    const reason = overlap ? 'overlap' : inside ? 'leave gaps' : 'reach outside';
    const place = `${area.x},${area.y} ${area.width}x${area.height}`;
    return [`The windows ${reason} in ${place}: ${windows.map(window => window.summary).join(', ')}`];
}
