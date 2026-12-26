import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

export const options: Options = {
    known_bug: { touch: 'a window that is dropped with a finger goes to where the mouse pointer is' },
};

/** Tests that the user can move a window to the other side of its neighbor and back. */
export async function run(desktop: Desktop) {
    const first = await desktop.open_window('first');
    const second = await desktop.open_window('second');

    await desktop.rearrange(() => desktop.user.move(first, 'right'));
    desktop.expect_tile(second, 0, 32, 640, 688);
    desktop.expect_tile(first, 640, 32, 640, 688);

    await desktop.rearrange(() => desktop.user.move(first, 'left'));
    desktop.expect_tile(first, 0, 32, 640, 688);
    desktop.expect_tile(second, 640, 32, 640, 688);
}
