import type Mtk from 'gi://Mtk';

import type { MonitorID, WindowID, WorkspaceID } from '../common/ids.js';
import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Layout } from './layout.js';
import type { Leaf } from './leaf.js';
import type { Workspace, WorkspaceList } from './workspace_list.js';

import { Fork, type ForkJson } from './fork.js';

export type TreeJson = {
    root: ForkJson;
    monitor: MonitorID;
    workspace: WorkspaceID;
};

export class Tree {
    root!: Fork;

    monitor: MonitorID;

    workspace: Workspace;

    on_primary_display: boolean;

    constructor(
        monitor: MonitorID,
        workspace: Workspace,
        on_primary_display: boolean,
        private readonly workspaces: WorkspaceList,
    ) {
        this.monitor = monitor;
        this.workspace = workspace;
        this.on_primary_display = on_primary_display;
    }

    toJson(): TreeJson {
        return { root: this.root.toJson(), monitor: this.monitor, workspace: this.index() };
    }

    /** Null once none of its windows are open any more */
    static fromJson(
        json: TreeJson,
        workspaces: WorkspaceList,
        on_primary_display: boolean,
        window_of: (id: WindowID) => ShatterWindow | null,
        revived: Map<number, Fork>,
        tabbed: Leaf[],
    ): Tree | null {
        const workspace = workspaces.at(json.workspace) ?? workspaces.active();
        const tree = new Tree(json.monitor, workspace, on_primary_display, workspaces);
        const root = Fork.fromJson(json.root, tree, window_of, revived, tabbed, true);
        if (!root || root.is_leaf()) return null;

        tree.root = root;
        return tree;
    }

    move_to(workspace: WorkspaceID) {
        const found = this.workspaces.at(workspace);
        if (found) this.workspace = found;
    }

    migrate(
        layout: Layout,
        monitor: MonitorID,
        workspace: WorkspaceID,
        on_primary_display: boolean,
        area: Mtk.Rectangle,
    ) {
        this.monitor = monitor;
        this.move_to(workspace);
        this.on_primary_display = on_primary_display;

        for (const window of this.windows()) window.change_workspace(workspace);

        this.root.set_area(area.copy());
        this.root.lay_out(layout, area);
    }

    windows(): Iterable<ShatterWindow> {
        return this.root.windows_below();
    }

    /** -1 once the workspace has been removed */
    index(): WorkspaceID {
        return this.workspaces.index_of(this.workspace);
    }

    is_on(workspace: WorkspaceID): boolean {
        return this.workspaces.at(workspace) === this.workspace;
    }
}
