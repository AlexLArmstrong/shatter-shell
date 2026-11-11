import Mtk from 'gi://Mtk';

import type { Desktop } from '../core/desktop.js';

import { monitorID, workspaceID } from '../core/ids.js';
import { cursor_rect } from '../lib.js';

/** The desktop as mutter has it now */
export class MutterDesktop implements Desktop {
    active_monitor(): MonitorID {
        return monitorID(global.display.get_current_monitor());
    }

    active_workspace(): WorkspaceID {
        return workspaceID(global.workspace_manager.get_active_workspace_index());
    }

    work_area(monitor: MonitorID): Mtk.Rectangle {
        return global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor);
    }

    pointer(): [Mtk.Rectangle, MonitorID] {
        const cursor = cursor_rect();
        return [cursor, monitorID(global.display.get_monitor_index_for_rect(cursor))];
    }

    switch_to(workspace: WorkspaceID) {
        global.workspace_manager.get_workspace_by_index(workspace)?.activate(global.get_current_time());
    }
}
