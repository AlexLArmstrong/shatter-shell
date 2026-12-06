import Mtk from 'gi://Mtk';

import type { Fork } from '../tree/fork.js';

export interface MonitorInfo {
    area: Mtk.Rectangle;
    ws: Mtk.Rectangle;
}

export interface Migration {
    tree: Fork;
    monitor: MonitorID;
    work_area: Mtk.Rectangle;
    moved: boolean;
}

export function monitor_changes(
    placements: Iterable<[before: MonitorID, now: MonitorID]>,
    old_primary: MonitorID,
    new_primary: MonitorID,
): Map<MonitorID, MonitorID> {
    const changes = new Map<MonitorID, MonitorID>();

    for (const [before, now] of placements) {
        changes.set(before, before === old_primary ? new_primary : now);
    }

    return changes;
}

export function unchanged_monitors(changes: Map<MonitorID, MonitorID>): Set<MonitorID> {
    const unchanged = new Set<MonitorID>();

    for (const [before, now] of changes) {
        if (before === now) unchanged.add(now);
    }

    return unchanged;
}

export function plan_migrations(
    trees: Iterable<Fork>,
    changes: Map<MonitorID, MonitorID>,
    monitors: Map<MonitorID, MonitorInfo>,
): Array<Migration> {
    const migrations = [];

    for (const tree of trees) {
        const before = tree.monitor;
        const now = changes.get(before);
        const target = now === undefined ? undefined : monitors.get(now);
        let migration: Migration | null = null;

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

export function workspace_on(
    monitor: MonitorID,
    claimed: Set<MonitorID>,
    unused_workspace: (monitor: MonitorID) => WorkspaceID,
): WorkspaceID {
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
