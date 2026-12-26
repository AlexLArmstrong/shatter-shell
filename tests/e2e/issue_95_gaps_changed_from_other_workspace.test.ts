import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

export const options: Options = { known_bug: '#95' };

/** Tests that a stack on another workspace stays hidden when all windows are tiled again. */
export async function run(desktop: Desktop) {
    await desktop.open_stack('first', 'last');
    await desktop.switch_to_workspace(1);
    await desktop.settle();

    desktop.configure({ 'gap-inner': 2 });
    await desktop.settle();
}
