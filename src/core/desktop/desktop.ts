import Mtk from 'gi://Mtk';

import type { ShatterWindow } from '../windows/shatter_window.js';

import { monitorID, workspaceID } from '../common/ids.js';

export interface Desktop {
    active_monitor(): MonitorID;

    active_workspace(): WorkspaceID;

    work_area(monitor: MonitorID): Mtk.Rectangle;

    pointer(): [Mtk.Rectangle, MonitorID];

    switch_to(workspace: WorkspaceID): void;
}

function known([monitor, workspace]: [number, number]): MonitorWorkspaceID {
    return [monitorID(Math.max(monitor, 0)), workspaceID(Math.max(workspace, 0))];
}

export function here(desktop: Desktop): MonitorWorkspaceID {
    return known([desktop.active_monitor(), desktop.active_workspace()]);
}

export function place_of(window: ShatterWindow): MonitorWorkspaceID {
    return known([window.monitor_id(), window.workspace_id()]);
}

export function placement(
    tree: { monitor: MonitorID; workspace: WorkspaceID } | null,
    window: ShatterWindow,
): MonitorWorkspaceID {
    return tree ? [tree.monitor, tree.workspace] : place_of(window);
}
