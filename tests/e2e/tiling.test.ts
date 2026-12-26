// oxlint-disable no-await-in-loop

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { press } from './utils/keyboard.js';

/** Opens four windows, one in each corner. */
async function open_grid(desktop: Desktop) {
    const top_left = await desktop.open_window('top left');
    const top_right = await desktop.open_window('top right');
    await desktop.focus(top_left);
    const bottom_left = await desktop.open_window('bottom left');
    await desktop.focus(top_right);
    const bottom_right = await desktop.open_window('bottom right');
    desktop.expect_tile(top_left, 0, 32, 640, 344);
    desktop.expect_tile(bottom_right, 640, 376, 640, 344);
    return { top_left, top_right, bottom_left, bottom_right };
}

export const cases: Cases = {
    'direction keys focus the window in that direction': async desktop => {
        const { top_left, top_right, bottom_left, bottom_right } = await open_grid(desktop);
        await desktop.focus(top_left);
        const path: [string, TestWindow][] = [
            ['right', top_right],
            ['down', bottom_right],
            ['left', bottom_left],
            ['up', top_left],
        ];
        for (const [direction, window] of path) {
            await press(`focus-${direction}`);
            await desktop.settle();
            desktop.expect(window.focused, `Super+${direction} didn't focus ${window.summary}`);
        }
    },

    'windows moved with the keyboard tile into place': async desktop => {
        const left = await desktop.open_window('left');
        const top_right = await desktop.open_window('top right');
        const bottom_right = await desktop.open_window('bottom right');

        await desktop.adjust(left, 'tile-move-right');
        desktop.expect(left.tile.x > 0 || left.tile.width === 1280, `Wasn't moved: ${left.summary}`);
        desktop.expect_tiled(left, top_right, bottom_right);
    },
};
