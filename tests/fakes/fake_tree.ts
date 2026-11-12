/** Fakes and helpers for the tests of the Forest and its parts */

import type { Rect } from '../../src/core/geometry/geom.js';
import type { TabBar } from '../../src/core/tree/node.js';

import { monitorID, workspaceID } from '../../src/core/common/ids.js';
import { LayoutSizes } from '../../src/core/geometry/layout_sizes.js';
import { Forest, type TreeEnv } from '../../src/core/tree/forest.js';

/** A tab bar that remembers what it was asked */
export class FakeTabBar implements TabBar {
    activated: Array<number> = [];
    destroyed = false;
    /** How often it was drawn again */
    updates = 0;
    activate(window: number) {
        this.activated.push(window);
    }
    update() {
        this.updates += 1;
    }
    destroy() {
        this.destroyed = true;
    }
}

export const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/** The environment of a forest, with workspaces A and B, of which A is active */
export function env_of(windows: Array<number>, focused: number | null = null) {
    const active: object = { name: 'A' };
    const workspaces: Array<object> = [active, { name: 'B' }];
    /** The work area of every monitor, and whether smart gaps are on, which a test can change */
    const screen = { work_area: at(0, 0, 1600, 900), smart_gaps: false, workspaces_only_on_primary: false };
    const warnings: Array<string> = [];
    const env: TreeEnv = {
        workspaces: {
            index_of: w => workspaces.indexOf(w),
            at: i => workspaces[i] ?? null,
            count: () => workspaces.length,
            append: () => workspaces.push({ name: `${workspaces.length}` }),
        },
        sizes: new LayoutSizes(1),
        has_window: window => windows.includes(window),
        has_focus: window => window === focused,
        primary_monitor: () => monitorID(0),
        work_area: () => screen.work_area,
        smart_gaps: () => screen.smart_gaps,
        workspaces_only_on_primary: () => screen.workspaces_only_on_primary,
        active_workspace: () => active,
        warn: message => warnings.push(message),
    };
    return { env, warnings, workspaces, screen };
}

export const AUTO = { auto: 0 } as const;

/** A forest with one tree of window 1, on monitor 0 and workspace 0, and what it attached and detached */
export function forest_with_one(windows: Array<number> = [1, 2, 3, 4], focused: number | null = null) {
    const { env, warnings } = env_of(windows, focused);
    const forest = new Forest(env);
    const attached: Array<number> = [];
    const detached: Array<number> = [];
    forest.connect_on_attach(w => attached.push(w)).connect_on_detach(w => detached.push(w));
    const top = forest.create_toplevel(1, at(0, 0, 1000, 500), [monitorID(0), workspaceID(0)]);
    return { forest, top, attached, detached, warnings };
}

/** How many leaves of the forest's trees hold `window`, which is at most one in a sound forest */
export function leaves_holding(forest: Forest, window: number): number {
    let count = 0;
    for (const top of forest.toplevels()) {
        for (const side of forest.iter(top)) {
            if (side.is_leaf() && side.inner.entities.includes(window)) count += 1;
        }
    }
    return count;
}
