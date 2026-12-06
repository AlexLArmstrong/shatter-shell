import type { Fork } from './fork.js';

/** The workspaces as the display server has them now */
export interface WorkspaceList {
    /** The index that `workspace` has now, or -1 if it has been removed */
    index_of(workspace: object): number;

    /** The workspace that has this index now, if there is one */
    at(index: number): object | null;

    /** How many workspaces there are */
    count(): number;

    /** Adds a workspace after the last one */
    append(): void;
}

/**
 * What a tree knows about where it is: its monitor and its workspace. Every fork of the tree shares
 * this one object, so that moving the tree only changes it once, and its forks can't disagree.
 */
export class Tree {
    readonly root: Fork;

    monitor: MonitorID;

    /**
     * The workspace that the tree is on. This is the display server's own workspace rather than its
     * index, as the workspaces are renumbered whenever one before it is removed or they're
     * reordered, and the tree must stay where it is. It's only compared, never asked anything.
     */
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

    /** The index of the tree's workspace now, or -1 if it has been removed */
    index(): number {
        return this.workspaces.index_of(this.workspace);
    }

    /** Whether the tree's workspace still exists, rather than having been removed */
    workspace_exists(): boolean {
        return this.index() !== -1;
    }

    /** Whether the tree is on this workspace, given by its index as it is now */
    is_on(workspace: WorkspaceID): boolean {
        return this.workspaces.at(workspace) === this.workspace;
    }

    /** Moves the tree to the workspace that has this index now, if there is one */
    move_to(workspace: WorkspaceID) {
        const found = this.workspaces.at(workspace);
        if (found) this.workspace = found;
    }
}
