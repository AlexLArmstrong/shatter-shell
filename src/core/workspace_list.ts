export interface WorkspaceList {
    /** -1 if the workspace has been removed */
    index_of(workspace: object): WorkspaceID;

    at(index: number): object | null;

    active(): object;
}
