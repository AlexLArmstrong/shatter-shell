import Mtk from 'gi://Mtk';
/**
 * What happens to the tiling trees when monitors are added or removed.
 *
 * The monitor and workspace ids are generic, so that tests can use plain numbers.
 */

/** A monitor's area, and the part of it that windows may use */
export interface MonitorInfo<R extends Mtk.Rectangle = Mtk.Rectangle> {
    area: R;
    ws: R;
}

/** A tree, as far as moving it to another monitor goes */
export interface Tree<Monitor> {
    monitor: Monitor;
}

/** Where a tree goes */
export interface Migration<T, Monitor, R extends Mtk.Rectangle = Mtk.Rectangle> {
    tree: T;
    monitor: Monitor;
    /** The part of `monitor` that windows may use */
    work_area: R;
    /** Whether the tree moved to another monitor, and so needs a workspace there */
    moved: boolean;
}

/**
 * Which monitor the trees of each monitor go to, worked out from where their windows were and are
 * now. A window that was on the old primary monitor follows the primary one. Any other window says
 * where it is now. When the windows of a monitor disagree, the last one wins.
 *
 * @param placements Each window's monitor before, and now
 */
export function monitor_changes<Monitor>(
    placements: Iterable<[before: Monitor, now: Monitor]>,
    old_primary: Monitor,
    new_primary: Monitor,
): Map<Monitor, Monitor> {
    const changes = new Map<Monitor, Monitor>();

    for (const [before, now] of placements) {
        changes.set(before, before === old_primary ? new_primary : now);
    }

    return changes;
}

/** The monitors whose trees stay on them */
export function unchanged_monitors<Monitor>(changes: Map<Monitor, Monitor>): Set<Monitor> {
    const unchanged = new Set<Monitor>();

    for (const [before, now] of changes) {
        if (before === now) unchanged.add(now);
    }

    return unchanged;
}

/**
 * Where each tree goes. A tree on a monitor that changed to another one goes there, if that one is
 * known, and is put on it right away. Each tree follows the change of the monitor it was on, and no
 * further, since the changes say where its windows are now. Any other tree, including one on a monitor
 * that is unchanged, keeps its workspace, if its monitor is still known. A tree whose monitor is gone,
 * with nowhere to go, isn't migrated.
 */
export function plan_migrations<Monitor, T extends Tree<Monitor>, R extends Mtk.Rectangle>(
    trees: Iterable<T>,
    changes: Map<Monitor, Monitor>,
    monitors: Map<Monitor, MonitorInfo<R>>,
): Array<Migration<T, Monitor, R>> {
    const migrations = [];

    for (const tree of trees) {
        const before = tree.monitor;
        const now = changes.get(before);
        const target = now === undefined ? undefined : monitors.get(now);
        let migration: Migration<T, Monitor, R> | null = null;

        // A tree whose monitor is unchanged keeps its workspace
        if (now !== undefined && target && now !== before) {
            tree.monitor = now;
            migration = { tree, monitor: now, work_area: target.ws, moved: true };
        } else {
            const monitor = monitors.get(before);
            if (monitor) migration = { tree, monitor: before, work_area: monitor.ws, moved: false };
        }

        if (migration) migrations.push(migration);
    }

    return migrations;
}

/**
 * The workspace on `monitor` for a tree that moved there. The first tree to arrive on a monitor
 * whose trees didn't stay gets its first workspace, and every later one an unused workspace.
 *
 * @param claimed The monitors that already have a tree on their first workspace, which this adds to
 */
export function workspace_on<Monitor, Workspace>(
    monitor: Monitor,
    claimed: Set<Monitor>,
    unused_workspace: (monitor: Monitor) => Workspace,
): Workspace | 0 {
    if (claimed.has(monitor)) return unused_workspace(monitor);

    claimed.add(monitor);
    return 0;
}

/** The lowest workspace number that isn't in `occupied` */
export function lowest_unused_workspace(occupied: Iterable<number>): number {
    const used = new Set(occupied);

    let workspace = 0;
    while (used.has(workspace)) workspace += 1;

    return workspace;
}
