// oxlint-disable no-await-in-loop

import type Mtk from 'gi://Mtk';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

import { press } from './utils/keyboard.js';
import { describe, type TestWindow } from './utils/window.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }] };

/**
 * How far a window may be from its exact place on the new monitor.
 *
 * Splits snap to a grid of 32 pixels, and tab bars don't grow with the monitor.
 */
const TOLERANCE = 32;

async function shrink(desktop: Desktop, window: TestWindow, direction: 'left' | 'up', steps: number) {
    await desktop.focus(window);
    await desktop.rearrange(async () => {
        await press('tile-enter');
        for (let i = 0; i < steps; i += 1) await press(`tile-resize-${direction}`);
        await press('tile-accept');
    });
}

async function open_windows(desktop: Desktop) {
    const left = await desktop.open_window('left');
    const top_right = await desktop.open_window('top right');
    await desktop.open_window('bottom right');
    await shrink(desktop, left, 'left', 3);
    await shrink(desktop, top_right, 'up', 1);

    await desktop.switch_to_workspace(1);
    const top = await desktop.open_window('top');
    await desktop.open_window('bottom');
    await desktop.rearrange(() => press('tile-orientation'));
    await shrink(desktop, top, 'up', 1);

    await desktop.switch_to_workspace(2);
    const beside_stack = await desktop.open_window('beside stack');
    await desktop.open_stack('first tab', 'last tab');
    await shrink(desktop, beside_stack, 'left', 2);
}

function is_close(before: Mtk.Rectangle, after: Mtk.Rectangle, old_area: Mtk.Rectangle, new_area: Mtk.Rectangle) {
    const scale_x = new_area.width / old_area.width;
    const scale_y = new_area.height / old_area.height;
    const left = new_area.x + (before.x - old_area.x) * scale_x;
    const top = new_area.y + (before.y - old_area.y) * scale_y;

    return (
        Math.abs(after.x - left) <= TOLERANCE
        && Math.abs(after.y - top) <= TOLERANCE
        && Math.abs(after.width - before.width * scale_x) <= TOLERANCE
        && Math.abs(after.height - before.height * scale_y) <= TOLERANCE
    );
}

/** Tests that windows stay as they were when the monitor is swapped while the session is locked. */
export async function run(desktop: Desktop) {
    await open_windows(desktop);

    const { workspace_manager } = global;
    const old_area = Main.layoutManager.getWorkAreaForMonitor(0);
    const old_workspaces = workspace_manager.n_workspaces;
    const before = desktop.windows.map(window => ({ ...window.placement(), tile: window.tile }));

    await desktop.lock();
    await desktop.swap_monitor(1920, 1080);
    await desktop.unlock();
    await desktop.settle();

    const new_area = Main.layoutManager.getWorkAreaForMonitor(0);
    const workspaces = workspace_manager.n_workspaces;
    desktop.expect(
        workspaces === old_workspaces,
        `There were ${old_workspaces} workspaces, now there are ${workspaces}`,
    );
    desktop.windows.forEach((window, i) => {
        const old = before[i]!;
        const after = window.placement();
        desktop.expect(
            after.workspace === old.workspace
                && after.visible === old.visible
                && after.focused === old.focused
                && is_close(old.tile, window.tile, old_area, new_area),
            `Was at ${describe(old)}: ${window.summary}`,
        );
    });
}
