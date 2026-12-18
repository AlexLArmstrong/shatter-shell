import type { MonitorID, WorkspaceID } from './common/ids.js';
export interface TreePlace {
    readonly monitor: MonitorID;
    readonly workspace: WorkspaceID;
    readonly window_workspaces: readonly WorkspaceID[];
}

/** A tree follows most of its windows, but stays where it is if the other workspace already has one. */
export function plan_tree_moves(trees: readonly TreePlace[]): Map<TreePlace, WorkspaceID> {
    const moves = new Map<TreePlace, WorkspaceID>();
    for (const tree of trees) {
        const workspace = main_workspace(tree);
        if (workspace !== tree.workspace) moves.set(tree, workspace);
    }

    // A tree that has to stay can be in the way of another one
    let is_settled = false;
    while (!is_settled) {
        is_settled = true;
        const taken = new Set<string>();
        for (const tree of trees) {
            if (!moves.has(tree) && !is_abandoned(tree)) taken.add(`${tree.monitor},${tree.workspace}`);
        }

        for (const [tree, workspace] of moves) {
            const place = `${tree.monitor},${workspace}`;
            if (taken.has(place)) {
                moves.delete(tree);
                is_settled = false;
            }
            taken.add(place);
        }
    }

    return moves;
}

function is_abandoned({ workspace, window_workspaces }: TreePlace): boolean {
    return window_workspaces.length > 0 && !window_workspaces.includes(workspace);
}

function main_workspace({ workspace, window_workspaces }: TreePlace): WorkspaceID {
    const counts = new Map<WorkspaceID, number>();
    for (const id of window_workspaces) counts.set(id, (counts.get(id) ?? 0) + 1);

    let main = workspace;
    for (const [id, count] of counts) {
        if (count > (counts.get(main) ?? 0)) main = id;
    }
    return main;
}
