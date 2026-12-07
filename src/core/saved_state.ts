/** A window, by mutter's stable sequence */
export type WindowId = number;

/** A rectangle as x, y, width and height */
export type SavedRect = [x: number, y: number, width: number, height: number];

/** A fork: its branches, which way it splits, and the share of its length the left branch takes */
export type SavedFork = {
    /** Names the fork within the saved state, so minimized windows can find their way back */
    id: number;
    horizontal: boolean;
    ratio: number;
    left: SavedNode;
    /** Only the root fork of a lone window has no right branch */
    right: SavedNode | null;
};

export type SavedNode = { window: WindowId } | { stack: WindowId[]; active: WindowId } | { fork: SavedFork };

/** A tree of tiled windows on a monitor's workspace */
export type SavedTree = { monitor: MonitorID; workspace: WorkspaceID; root: SavedFork };

/** Where a minimized window goes back to: a side of a fork, or the stack on that side */
export type SavedPlace = { window: WindowId; fork: number; left: boolean; stacked: boolean };

/** The monitors as they were, so that changes while locked are still noticed */
export type SavedDisplays = [primary: MonitorID, monitors: Array<[MonitorID, { area: SavedRect; ws: SavedRect }]>];

/** What the user arranged, kept while the screen is locked and the extension is disabled */
export type SavedState = {
    version: typeof VERSION;
    trees: SavedTree[];
    places: SavedPlace[];
    /** Windows the user made float */
    floating: WindowId[];
    /** Windows the user made tile although an exception floats them */
    force_tiled: WindowId[];
    /** Floating windows snapped to the grid */
    snapped: WindowId[];
    displays: SavedDisplays;
};

/** Changes whenever the format does, so that a state saved by another version is dropped */
const VERSION = 1;

export function saved_state(
    trees: SavedTree[],
    places: SavedPlace[],
    floating: WindowId[],
    force_tiled: WindowId[],
    snapped: WindowId[],
    displays: SavedDisplays,
): SavedState {
    return { version: VERSION, trees, places, floating, force_tiled, snapped, displays };
}

/** Reads a saved state, or null if there is none or another version saved it. */
export function parse_saved_state(text: string): SavedState | null {
    if (!text) return null;
    try {
        const json: unknown = JSON.parse(text);
        if (typeof json !== 'object' || json === null || !('version' in json) || json.version !== VERSION) return null;
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return json as SavedState;
    } catch {
        return null;
    }
}

/** The first window of a branch: the one that the rest of the branch is built around */
export function first_window(node: SavedNode): WindowId {
    if ('window' in node) return node.window;
    if ('stack' in node) return node.stack[0]!;
    return first_window(node.fork.left);
}

/** The branch without the windows that are gone, or null if none is left. */
function prune_node(node: SavedNode, alive: (id: WindowId) => boolean, forks: Set<number>): SavedNode | null {
    if ('window' in node) return alive(node.window) ? node : null;
    if ('stack' in node) {
        const stack = node.stack.filter(alive);
        if (stack.length === 0) return null;
        return { stack, active: stack.includes(node.active) ? node.active : stack[0]! };
    }
    const fork = prune_fork(node.fork, alive, forks);
    if (fork === null) return null;
    // A fork that lost a branch is replaced by the branch that is left
    return fork.right === null ? fork.left : { fork };
}

/** The fork without the windows that are gone, with its right branch moved left if its left one went. */
function prune_fork(fork: SavedFork, alive: (id: WindowId) => boolean, forks: Set<number>): SavedFork | null {
    const left = prune_node(fork.left, alive, forks);
    const right = fork.right && prune_node(fork.right, alive, forks);
    if (left === null && right === null) return null;
    if (left === null || right === null) return { ...fork, left: (left ?? right)!, right: null };
    forks.add(fork.id);
    return { ...fork, left, right };
}

/**
 * The state without the windows that are gone, and without the places of forks that are gone.
 *
 * `alive` says whether a window can be tiled again.
 */
export function prune(state: SavedState, alive: (id: WindowId) => boolean): SavedState {
    const forks = new Set<number>();
    const trees: SavedTree[] = [];
    for (const tree of state.trees) {
        const root = prune_fork(tree.root, alive, forks);
        if (root === null) continue;
        forks.add(root.id);
        trees.push({ ...tree, root });
    }
    return {
        ...state,
        trees,
        places: state.places.filter(place => forks.has(place.fork)),
    };
}

/** One step of building a saved tree again */
export type RebuildStep =
    /** Places the tree's first window on its own, which makes the root fork */
    | { kind: 'start'; window: WindowId; fork: number }
    /** Places `window` beside `onto`, which makes `fork` with `onto` on the left */
    | { kind: 'split'; onto: WindowId; window: WindowId; fork: number; horizontal: boolean; ratio: number }
    /** Makes `onto` a stack, and adds `windows` to it in order */
    | { kind: 'stack'; onto: WindowId; windows: WindowId[]; active: WindowId };

/**
 * The steps that build a saved tree again, each placing windows beside ones already placed.
 *
 * Every fork is made by splitting its first window's place before its branches are built, so the
 * windows that the steps place onto are always on their own.
 */
export function rebuild_steps(tree: SavedTree): RebuildStep[] {
    const steps: RebuildStep[] = [];

    const node = (n: SavedNode) => {
        if ('stack' in n) {
            const [onto, ...windows] = n.stack;
            steps.push({ kind: 'stack', onto: onto!, windows, active: n.active });
        } else if ('fork' in n) {
            fork(n.fork);
        }
    };

    const fork = (f: SavedFork) => {
        if (f.right) {
            const { id, horizontal, ratio } = f;
            const onto = first_window(f.left);
            steps.push({ kind: 'split', onto, window: first_window(f.right), fork: id, horizontal, ratio });
            node(f.left);
            node(f.right);
        } else {
            node(f.left);
        }
    };

    steps.push({ kind: 'start', window: first_window(tree.root.left), fork: tree.root.id });
    fork(tree.root);
    return steps;
}
