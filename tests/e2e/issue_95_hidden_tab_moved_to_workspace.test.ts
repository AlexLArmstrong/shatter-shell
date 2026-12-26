import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

export const options: Options = { known_bug: '#95' };

/** Tests that an inactive tab can be seen on the workspace it gets moved to. */
export async function run(desktop: Desktop) {
    const [tab, , last] = await desktop.open_stack('first', 'second', 'last');

    await desktop.race(async pause => {
        tab!.send_to_workspace(1);
        await pause();
        await desktop.switch_to_workspace(1);
        await desktop.settle();

        tab!.send_to_workspace(0);
        await desktop.switch_to_workspace(0);
        await desktop.focus(last!);
    });
}
