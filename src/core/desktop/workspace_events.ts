export interface WindowState<Window, Workspace> {
    window: Window;
    workspace: Workspace;
    index: number;
}

export interface TreeState<Tree, Window, Workspace> {
    fork: Tree;
    index: number;
    windows: Array<WindowState<Window, Workspace>>;
}

export type WorkspaceEvent<Tree, Window, Workspace> =
    | { kind: 'inserted'; trees: Array<[Tree, number]> }
    | { kind: 'removed'; fork: Tree; to: Workspace }
    | { kind: 'window_moved'; window: Window };

interface Findings<Tree, Window> {
    explained: Set<Window>;
    moves: Map<Tree, number>;
}

type Recognizer = <Tree, Window, Workspace>(
    trees: Array<TreeState<Tree, Window, Workspace>>,
    findings: Findings<Tree, Window>,
) => Array<WorkspaceEvent<Tree, Window, Workspace>>;

const removed: Recognizer = <Tree, Window, Workspace>(
    trees: Array<TreeState<Tree, Window, Workspace>>,
    { explained, moves }: Findings<Tree, Window>,
) => {
    const events: Array<WorkspaceEvent<Tree, Window, Workspace>> = [];

    for (const tree of trees) {
        const [first] = tree.windows;
        if (tree.index !== -1 || !first || first.index === -1) continue;
        if (!tree.windows.every(window => window.workspace === first.workspace)) continue;

        events.push({ kind: 'removed', fork: tree.fork, to: first.workspace });
        moves.set(tree.fork, first.index);
        for (const window of tree.windows) explained.add(window.window);
    }

    return events;
};

const inserted: Recognizer = <Tree, Window, Workspace>(
    trees: Array<TreeState<Tree, Window, Workspace>>,
    { explained, moves }: Findings<Tree, Window>,
) => {
    const live = trees.filter(tree => tree.index !== -1 && tree.windows.length > 0);
    const moved_on = (tree: TreeState<Tree, Window, Workspace>) =>
        tree.windows.filter(window => window.index === tree.index + 1);

    const candidates = new Set(live.filter(tree => moved_on(tree).length > 0).map(tree => tree.index));
    for (const at of Array.from(candidates).sort((a, b) => b - a)) {
        if (!inserted_at(live, at)) continue;

        const moving = live.filter(tree => tree.index >= at && moved_on(tree).length > 0);
        for (const tree of moving) {
            moves.set(tree.fork, tree.index + 1);
            for (const window of moved_on(tree)) explained.add(window.window);
        }

        const event: WorkspaceEvent<Tree, Window, Workspace> = {
            kind: 'inserted',
            trees: moving.map(tree => [tree.fork, tree.index + 1]),
        };
        return [event];
    }

    return [];
};

function inserted_at<Tree, Window, Workspace>(live: Array<TreeState<Tree, Window, Workspace>>, at: number): boolean {
    let stray = 0;
    for (const tree of live) {
        const expected = tree.index >= at ? tree.index + 1 : tree.index;
        for (const window of tree.windows) {
            if (window.index === expected) continue;
            if (window.index !== at) return false;
            stray += 1;
        }
    }

    return stray <= 1;
}

const RECOGNIZERS: Array<Recognizer> = [removed, inserted];

export function analyze<Tree, Window, Workspace>(
    trees: Array<TreeState<Tree, Window, Workspace>>,
): Array<WorkspaceEvent<Tree, Window, Workspace>> {
    const events: Array<WorkspaceEvent<Tree, Window, Workspace>> = [];
    const findings: Findings<Tree, Window> = { explained: new Set(), moves: new Map() };

    for (const recognize of RECOGNIZERS) events.push(...recognize(trees, findings));

    for (const tree of trees) {
        const index = findings.moves.get(tree.fork) ?? tree.index;
        for (const window of tree.windows) {
            if (!findings.explained.has(window.window) && window.index !== index) {
                events.push({ kind: 'window_moved', window: window.window });
            }
        }
    }

    return events;
}
