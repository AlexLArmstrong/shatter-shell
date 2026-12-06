import Mtk from 'gi://Mtk';

import type { Desktop } from '../../core/desktop/desktop.js';
import type { WorkspaceList } from '../../core/tree/tree.js';

import { monitorID, workspaceID } from '../../core/common/ids.js';
import { cursor_rect } from '../common/lib.js';

/** The desktop as mutter has it now: where the user is, the monitors' work areas, and the workspaces */
export class MutterDesktop implements Desktop, WorkspaceList {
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

    /**
     * The index of each workspace when they were last listed. A lookup checks the index it finds
     * with mutter, so that it costs one call while the workspaces stay as they are, and lists them
     * again only once they changed.
     */
    private readonly indices = new Map<object, number>();

    index_of(workspace: object): number {
        const manager = global.workspace_manager;
        const cached = this.indices.get(workspace);
        if (cached !== undefined && manager.get_workspace_by_index(cached) === workspace) return cached;

        this.indices.clear();
        for (let index = 0; index < manager.get_n_workspaces(); index += 1) {
            const listed = manager.get_workspace_by_index(index);
            if (listed) this.indices.set(listed, index);
        }

        return this.indices.get(workspace) ?? -1;
    }

    at(index: number): object | null {
        return global.workspace_manager.get_workspace_by_index(index);
    }

    count(): number {
        return global.workspace_manager.get_n_workspaces();
    }

    append() {
        global.workspace_manager.append_new_workspace(true, global.get_current_time());
    }
}
