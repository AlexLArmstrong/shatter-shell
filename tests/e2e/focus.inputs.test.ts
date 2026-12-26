import type { Desktop } from './utils/desktop.js';

/** Tests that the user can focus windows beside each other and tabs. */
export async function run(desktop: Desktop) {
    const beside = await desktop.open_window('beside');
    const [first, last] = await desktop.open_stack('first', 'last');

    for (const window of [beside, last!, first!, beside, first!]) {
        // oxlint-disable-next-line no-await-in-loop
        await desktop.user.focus(window);
        // oxlint-disable-next-line no-await-in-loop
        await desktop.settle();
    }
}
