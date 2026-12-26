import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

import { wait_until } from './utils/wait.js';

export const options: Options = { known_bug: '#95' };

/** Tests that a stack on another workspace stays hidden when GNOME removes an empty workspace. */
export async function run(desktop: Desktop) {
    const only_window = await desktop.open_window('only window');
    await desktop.switch_to_workspace(1);
    await desktop.open_stack('first', 'last');
    await desktop.switch_to_workspace(2);
    await desktop.open_window('current');

    const { workspace_manager } = global;
    const count = workspace_manager.n_workspaces;
    await desktop.close(only_window);
    await wait_until(() => workspace_manager.n_workspaces < count, 'the empty workspace to be removed');
    await desktop.settle();
}
