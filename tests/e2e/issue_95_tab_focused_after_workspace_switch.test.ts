import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

export const options: Options = { known_bug: '#95' };

/** Tests that a tab is shown when it gets the focus after switching to its workspace. */
export async function run(desktop: Desktop) {
    const [first, , last] = await desktop.open_stack('first', 'second', 'last');

    await desktop.race(async pause => {
        await desktop.switch_to_workspace(1);
        await desktop.settle();
        await desktop.switch_to_workspace(0);
        await pause();
        await desktop.focus(first!);
        await desktop.settle();

        await desktop.focus(last!);
    });
}
