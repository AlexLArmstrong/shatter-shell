import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

export const options: Options = {
    known_bug: { touch: 'a window that is dropped with a finger goes to where the mouse pointer is' },
};

/** Tests that the user can stack two windows. */
export async function run(desktop: Desktop) {
    const left = await desktop.open_window('left');
    const right = await desktop.open_window('right');

    await desktop.rearrange(() => desktop.user.stack(left, right));
    desktop.expect_stack(left, right);
}
