import type { Fork } from './fork.js';

export interface WorkspaceList {
    index_of(workspace: object): number;

    at(index: number): object | null;

    count(): number;

    append(): void;
}

export class Tree {
    readonly root: Fork;

    monitor: MonitorID;

    workspace: object;

    on_primary_display: boolean;

    constructor(
        monitor: MonitorID,
        workspace: object,
        on_primary_display: boolean,
        private readonly workspaces: WorkspaceList,
        make_root: (tree: Tree) => Fork,
    ) {
        this.monitor = monitor;
        this.workspace = workspace;
        this.on_primary_display = on_primary_display;
        this.root = make_root(this);
    }

    index(): number {
        return this.workspaces.index_of(this.workspace);
    }

    workspace_exists(): boolean {
        return this.index() !== -1;
    }

    is_on(workspace: WorkspaceID): boolean {
        return this.workspaces.at(workspace) === this.workspace;
    }

    move_to(workspace: WorkspaceID) {
        const found = this.workspaces.at(workspace);
        if (found) this.workspace = found;
    }
}
