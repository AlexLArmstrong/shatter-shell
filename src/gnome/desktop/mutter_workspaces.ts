import type { WorkspaceList } from '../../core/tree/workspace_list.js';

import { workspaceID } from '../../core/ids.js';

export class MutterWorkspaces implements WorkspaceList {
    index_of(workspace: object): WorkspaceID {
        const manager = global.workspace_manager;
        for (let index = 0; index < manager.get_n_workspaces(); index += 1) {
            if (manager.get_workspace_by_index(index) === workspace) return workspaceID(index);
        }

        return workspaceID(-1);
    }

    at(index: number): object | null {
        return global.workspace_manager.get_workspace_by_index(index);
    }

    active(): object {
        return global.workspace_manager.get_active_workspace();
    }
}
