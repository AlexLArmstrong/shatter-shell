import type { Fork } from '../tree/fork.js';
import type { ShatterWindow } from '../windows/shatter_window.js';

export interface WindowState {
    window: ShatterWindow;
    workspace: object;
    index: number;
}

export interface TreeState {
    fork: Fork;
    index: number;
    windows: Array<WindowState>;
}

export type WorkspaceEvent =
    | { kind: 'inserted'; trees: Array<[Fork, number]> }
    | { kind: 'removed'; fork: Fork; to: object }
    | { kind: 'window_moved'; window: ShatterWindow };

interface Findings {
    explained: Set<ShatterWindow>;
    moves: Map<Fork, number>;
}

type Recognizer = (trees: Array<TreeState>, findings: Findings) => Array<WorkspaceEvent>;

const removed: Recognizer = (trees: Array<TreeState>, { explained, moves }: Findings) => {
    const events: Array<WorkspaceEvent> = [];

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

const inserted: Recognizer = (trees: Array<TreeState>, { explained, moves }: Findings) => {
    const live = trees.filter(tree => tree.index !== -1 && tree.windows.length > 0);
    const moved_on = (tree: TreeState) => tree.windows.filter(window => window.index === tree.index + 1);

    const candidates = new Set(live.filter(tree => moved_on(tree).length > 0).map(tree => tree.index));
    for (const at of Array.from(candidates).sort((a, b) => b - a)) {
        if (!inserted_at(live, at)) continue;

        const moving = live.filter(tree => tree.index >= at && moved_on(tree).length > 0);
        for (const tree of moving) {
            moves.set(tree.fork, tree.index + 1);
            for (const window of moved_on(tree)) explained.add(window.window);
        }

        const event: WorkspaceEvent = {
            kind: 'inserted',
            trees: moving.map(tree => [tree.fork, tree.index + 1]),
        };
        return [event];
    }

    return [];
};

function inserted_at(live: Array<TreeState>, at: number): boolean {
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

export function analyze(trees: Array<TreeState>): Array<WorkspaceEvent> {
    const events: Array<WorkspaceEvent> = [];
    const findings: Findings = { explained: new Set(), moves: new Map() };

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
