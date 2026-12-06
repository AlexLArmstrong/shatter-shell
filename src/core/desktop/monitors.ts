import Mtk from 'gi://Mtk';

import { type MonitorInfo, type Tree, monitor_changes, plan_migrations } from './monitor_changes.js';

/** What a change of the monitors means for the trees */
export type MonitorUpdate<Monitor> =
    /** There are as many monitors as before, so the trees only need fitting to their work areas again */
    | { kind: 'retile' }
    /** Monitors were added or removed, and the trees of each monitor in `changes` go to another one */
    | { kind: 'migrate'; changes: Map<Monitor, Monitor> };

/** Whether mutter has set up the monitors: there is at least one, and each has an area */
export function monitors_have_areas(areas: Iterable<Mtk.Rectangle>): boolean {
    let any = false;

    for (const area of areas) {
        if (area.width < 1 || area.height < 1) return false;
        any = true;
    }

    return any;
}

/** Whether mutter has worked out a monitor's work area, which is all of it until it has */
export function work_area_known(area: Mtk.Rectangle, work_area: Mtk.Rectangle): boolean {
    return !(area.width === work_area.width && area.height === work_area.height);
}

/** The monitors as the extension last saw them, and what a change of them means for the trees */
export class Monitors<Monitor, R extends Mtk.Rectangle = Mtk.Rectangle> {
    /** The primary monitor, as last seen */
    primary: Monitor;

    /** Each monitor's area and work area, as last seen */
    known: Map<Monitor, MonitorInfo<R>> = new Map();

    constructor(primary: Monitor) {
        this.primary = primary;
    }

    /**
     * Records the monitors as they are now, and says what that means for the trees.
     *
     * @param placements Each tiled window's monitor before, which is its tree's, and now. It's only
     *     read when monitors were added or removed.
     */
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

    /** Where each tree goes after `changes`, on the monitors as they're known now */
    plan<T extends Tree<Monitor>>(trees: Iterable<T>, changes: Map<Monitor, Monitor>) {
        return plan_migrations(trees, changes, this.known);
    }
}
