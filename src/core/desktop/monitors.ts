import Mtk from 'gi://Mtk';

import type { Fork } from '../tree/fork.js';

import { type MonitorInfo, monitor_changes, plan_migrations } from './monitor_changes.js';

export type MonitorUpdate = { kind: 'retile' } | { kind: 'migrate'; changes: Map<MonitorID, MonitorID> };

export function monitors_have_areas(areas: Iterable<Mtk.Rectangle>): boolean {
    let any = false;

    for (const area of areas) {
        if (area.width < 1 || area.height < 1) return false;
        any = true;
    }

    return any;
}

export function work_area_known(area: Mtk.Rectangle, work_area: Mtk.Rectangle): boolean {
    return !(area.width === work_area.width && area.height === work_area.height);
}

export class Monitors {
    primary: MonitorID;

    known: Map<MonitorID, MonitorInfo> = new Map();

    constructor(primary: MonitorID) {
        this.primary = primary;
    }

    update(
        primary: MonitorID,
        monitors: Map<MonitorID, MonitorInfo>,
        placements: () => Iterable<[before: MonitorID, now: MonitorID]>,
    ): MonitorUpdate {
        const changes = monitors.size === this.known.size ? null : monitor_changes(placements(), this.primary, primary);

        this.primary = primary;
        this.known = monitors;

        return changes ? { kind: 'migrate', changes } : { kind: 'retile' };
    }

    plan(trees: Iterable<Fork>, changes: Map<MonitorID, MonitorID>) {
        return plan_migrations(trees, changes, this.known);
    }
}
