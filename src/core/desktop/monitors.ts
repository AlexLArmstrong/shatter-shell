import Mtk from 'gi://Mtk';

import { type MonitorInfo, type Tree, monitor_changes, plan_migrations } from './monitor_changes.js';

export type MonitorUpdate<Monitor> = { kind: 'retile' } | { kind: 'migrate'; changes: Map<Monitor, Monitor> };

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

export class Monitors<Monitor, R extends Mtk.Rectangle = Mtk.Rectangle> {
    primary: Monitor;

    known: Map<Monitor, MonitorInfo<R>> = new Map();

    constructor(primary: Monitor) {
        this.primary = primary;
    }

    update(
        primary: Monitor,
        monitors: Map<Monitor, MonitorInfo<R>>,
        placements: () => Iterable<[before: Monitor, now: Monitor]>,
    ): MonitorUpdate<Monitor> {
        const changes = monitors.size === this.known.size ? null : monitor_changes(placements(), this.primary, primary);

        this.primary = primary;
        this.known = monitors;

        return changes ? { kind: 'migrate', changes } : { kind: 'retile' };
    }

    plan<T extends Tree<Monitor>>(trees: Iterable<T>, changes: Map<Monitor, Monitor>) {
        return plan_migrations(trees, changes, this.known);
    }
}
