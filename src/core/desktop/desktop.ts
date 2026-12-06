import type { Rect } from '../geometry/geom.js';
import type { ShatterWindow } from '../windows/shatter_window.js';

import { monitorID, workspaceID } from '../common/ids.js';

/** Where the user is, and what the monitors leave for windows, as the display server has it now */
export interface Desktop {
    active_monitor(): MonitorID;

    active_workspace(): WorkspaceID;

    /** The part of a monitor that windows may use, on the active workspace */
    work_area(monitor: MonitorID): Rect;

    /** The pointer, as a rectangle of one pixel, and the monitor it's on */
    pointer(): [Rect, MonitorID];

    /** Switches to the workspace with this index, if there is one */
    switch_to(workspace: WorkspaceID): void;
}

/** A monitor and workspace, with any that the display server doesn't know taken as the first */
function known([monitor, workspace]: [number, number]): MonitorWorkspaceID {
    return [monitorID(Math.max(monitor, 0)), workspaceID(Math.max(workspace, 0))];
}

/** The monitor and workspace that the user is on */
export function here(desktop: Desktop): MonitorWorkspaceID {
    return known([desktop.active_monitor(), desktop.active_workspace()]);
}

/** The monitor and workspace where the display server has a window now */
export function place_of(window: ShatterWindow): MonitorWorkspaceID {
    return known([window.monitor_id(), window.workspace_id()]);
}

/**
 * Where a window belongs. For a tiled window, that's its tree's monitor and workspace, which are the
 * extension's own record and only change when it moves the tree. For any other window, it's where the
 * display server has it now. There's no copy of where a window was last seen, which would go stale
 * whenever the display server renumbers workspaces or monitors.
 *
 * @param tree The tree that holds the window, if it's tiled
 */
export function placement(
    tree: { monitor: MonitorID; workspace: WorkspaceID } | null,
    window: ShatterWindow,
): MonitorWorkspaceID {
    return tree ? [tree.monitor, tree.workspace] : place_of(window);
}
