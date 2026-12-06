import Mtk from 'gi://Mtk';

export interface MonitorInfo<R extends Mtk.Rectangle = Mtk.Rectangle> {
    area: R;
    ws: R;
}

export interface Tree<Monitor> {
    monitor: Monitor;
}

export interface Migration<T, Monitor, R extends Mtk.Rectangle = Mtk.Rectangle> {
    tree: T;
    monitor: Monitor;
    work_area: R;
    moved: boolean;
}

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

export function unchanged_monitors<Monitor>(changes: Map<Monitor, Monitor>): Set<Monitor> {
    const unchanged = new Set<Monitor>();

    for (const [before, now] of changes) {
        if (before === now) unchanged.add(now);
    }

    return unchanged;
}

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

export function workspace_on<Monitor, Workspace>(
    monitor: Monitor,
    claimed: Set<Monitor>,
    unused_workspace: (monitor: Monitor) => Workspace,
): Workspace | 0 {
    if (claimed.has(monitor)) return unused_workspace(monitor);

    claimed.add(monitor);
    return 0;
}

export function lowest_unused_workspace(occupied: Iterable<number>): number {
    const used = new Set(occupied);

    let workspace = 0;
    while (used.has(workspace)) workspace += 1;

    return workspace;
}
