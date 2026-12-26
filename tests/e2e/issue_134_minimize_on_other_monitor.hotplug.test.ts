import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

import { press_gnome } from './utils/keyboard.js';
import { wait_until } from './utils/wait.js';

export const options: Options = {
    monitors: [
        { width: 1280, height: 720 },
        { width: 1280, height: 720 },
    ],
    known_bug: '#134',
};

/** Tests that a tiled window can be minimized after moving it to another monitor. */
export async function run(desktop: Desktop) {
    const window = await desktop.open_window('window');
    if (window.monitor !== 0) throw new Error(`Opened on monitor ${window.monitor}: ${window.summary}`);

    await press_gnome('move-to-monitor-right');
    await wait_until(() => window.monitor === 1, 'the window to be on the right monitor');
    await desktop.settle();

    window.minimize();
    await desktop.settle();
    desktop.expect(window.meta.minimized, `Isn't minimized, and is on monitor ${window.monitor}: ${window.summary}`);
}
