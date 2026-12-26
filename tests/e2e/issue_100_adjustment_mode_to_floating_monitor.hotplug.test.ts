import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

import { press, press_gnome } from './utils/keyboard.js';
import { wait_until } from './utils/wait.js';

export const options: Options = {
    monitors: [
        { width: 1280, height: 720 },
        { width: 1280, height: 720 },
    ],
    known_bug: '#100',
};

/** Tests that adjustment mode moves a tiled window to a monitor that only has a floating one. */
export async function run(desktop: Desktop) {
    const floating = await desktop.open_window('floating');
    await desktop.rearrange(() => press('toggle-floating'));
    await press_gnome('move-to-monitor-right');
    await wait_until(() => floating.monitor === 1, 'the floating window to be on the right monitor');

    await desktop.open_window('left');
    const moved = await desktop.open_window('moved');
    if (moved.monitor !== 0) throw new Error(`Opened on monitor ${moved.monitor}: ${moved.summary}`);

    await desktop.adjust(moved, 'tile-move-right');
    desktop.expect_tile(moved, 1280, 0, 1280, 720);
}
