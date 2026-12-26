// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { press, tap } from './utils/keyboard.js';
import { double_click, super_drag } from './utils/mouse.js';
import { flaky, known_bug } from './utils/tags.js';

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

function title_bar({ frame }: TestWindow): [number, number] {
    return [frame.x + Math.round(frame.width / 2), frame.y + 18];
}

function covers({ frame }: TestWindow, area: Mtk.Rectangle): boolean {
    return frame.equal(area);
}

const work_area = () => Main.layoutManager.getWorkAreaForMonitor(0);
const monitor_area = () => global.display.get_monitor_geometry(0);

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

    'a move with the keyboard also happens when adjustment mode is left right after it': known_bug(
        'leaving adjustment mode discards the last move',
        async desktop => {
            const left = await desktop.open_window('left');
            const right = await desktop.open_window('right');
            await desktop.race(async pause => {
                const { x } = left.tile;
                await desktop.focus(left);
                await press('tile-enter');
                await press(x === 0 ? 'tile-move-right' : 'tile-move-left');
                await pause();
                await press('tile-accept');
                await desktop.settle();
                desktop.expect(left.tile.x !== x, `Wasn't moved: ${left.summary}`);
                desktop.expect_tiled(left, right);
            });
        },
    ),

    'windows moved with the mouse tile into place': async desktop => {
        const left = await desktop.open_window('left');
        const top_right = await desktop.open_window('top right');
        const bottom_right = await desktop.open_window('bottom right');

        const { x, y, width, height } = bottom_right.frame;
        await desktop.rearrange(() => super_drag([200, 400], [x + width / 2, y + height - 20]));
        desktop.expect(left.tile.x === 640, `Wasn't moved: ${left.summary}`);
        desktop.expect_tiled(left, top_right, bottom_right);
    },

    'a window gets the space for its minimum size': async desktop => {
        const other = await desktop.open_window('other');
        const { window: wide } = await desktop.open_app('wide', { min_width: 900 });
        desktop.expect(wide.frame.width >= 900, `Is narrower than 900: ${wide.summary}`);
        desktop.expect_tiled(other, wide);
    },

    'windows change their place smoothly': flaky('a busy computer draws too few frames', async desktop => {
        const first = await desktop.open_window('first');
        const second = await desktop.open_window('second');
        const third = await desktop.open_window('third');
        desktop.configure({ 'animate-windows': 'on' });

        const actor = first.meta.get_compositor_private<Meta.WindowActor>();
        const seen = new Set<number>();
        const id = global.stage.connect('after-paint', () => seen.add(actor.scale_x));
        await desktop.close(second);
        // The next change interrupts the animation
        await Scripting.sleep(100);
        await desktop.close(third);
        await desktop.settle();
        global.stage.disconnect(id);

        const between = [...seen].filter(scale => scale > 0 && scale < 1);
        desktop.expect(between.length >= 3, `Was only drawn at the scales ${[...seen].join(', ')}`);
        desktop.expect(actor.scale_x === 1, `Ended at the scale ${actor.scale_x}`);
        desktop.expect_tiled(first);
    }),

    'windows of different sizes swap with the keyboard': async desktop => {
        const left = await desktop.open_window('left');
        const top_right = await desktop.open_window('top right');
        const bottom_right = await desktop.open_window('bottom right');
        const [old_left, old_right] = [left.frame.copy(), top_right.frame.copy()];

        await desktop.adjust(top_right, 'tile-swap-left');
        desktop.expect(covers(left, old_right) && covers(top_right, old_left), `Not swapped:\n${desktop.describe()}`);
        desktop.expect_tiled(left, top_right, bottom_right);

        await desktop.adjust(top_right, 'tile-swap-right');
        desktop.expect(top_right.tile.x === 640, `Wasn't swapped to the right: ${top_right.summary}`);
        desktop.expect_tiled(left, top_right, bottom_right);
    },

    'the keyboard resizes windows the same way in every corner': known_bug('#166', async desktop => {
        const grid = await open_grid(desktop);
        const windows = Object.values(grid);
        for (const window of windows) {
            for (const [shortcut, width, height] of [
                ['tile-resize-left', -64, 0],
                ['tile-resize-right', 64, 0],
                ['tile-resize-up', 0, -64],
                ['tile-resize-down', 0, 64],
            ] as const) {
                const before = window.frame.copy();
                await desktop.adjust(window, shortcut);
                const { frame } = window;
                const change = [frame.width - before.width, frame.height - before.height] as const;
                // Windows also snap to a grid, whose rows aren't 64 px high
                const fits = change[0] === width && Math.abs(change[1] - height) < 32;
                desktop.expect(fits, `${shortcut} resized ${window.name} by ${change.join('x')}`);
                desktop.expect_tiled(...windows);
            }
        }
    }),

    'the mouse resizes windows': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        await desktop.rearrange(() => super_drag([700, 400], [500, 400], Clutter.BUTTON_MIDDLE));
        desktop.expect(right.frame.width > 750, `Didn't get wider: ${right.summary}`);
        desktop.expect_tiled(left, right);

        const { width } = left.frame;
        await super_drag([width - 40, 400], [width + 160, 400], Clutter.BUTTON_MIDDLE);
        await desktop.settle();
        desktop.expect(left.frame.width > width + 100, `Didn't get wider than ${width}: ${left.summary}`);
        desktop.expect_tiled(left, right);
    },

    'the other windows take the place of a minimized one, until it returns': async desktop => {
        const left = await desktop.open_window('left');
        const top_right = await desktop.open_window('top right');
        const bottom_right = await desktop.open_window('bottom right');

        left.minimize();
        await desktop.settle();
        desktop.expect(left.meta.minimized, `Isn't minimized: ${left.summary}`);
        desktop.expect_tiled(top_right, bottom_right);

        left.unminimize();
        await desktop.settle();
        desktop.expect_tiled(left, top_right, bottom_right);
    },

    'Super+M maximizes a window and tiles it again': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        const before = right.frame.copy();

        await desktop.rearrange(() => tap(Clutter.KEY_Super_L, Clutter.KEY_m));
        desktop.expect(covers(right, work_area()), `Isn't maximized: ${right.summary}`);
        await desktop.rearrange(() => tap(Clutter.KEY_Super_L, Clutter.KEY_m));
        desktop.expect(covers(right, before), `Isn't back in place: ${right.summary}`);
        desktop.expect_tiled(left, right);
    },

    'a double click on the title bar maximizes a window and tiles it again': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        const before = right.frame.copy();

        await desktop.rearrange(() => double_click(title_bar(right)));
        desktop.expect(covers(right, work_area()), `Isn't maximized: ${right.summary}`);
        await desktop.rearrange(() => double_click(title_bar(right)));
        desktop.expect(covers(right, before), `Isn't back in place: ${right.summary}`);
        desktop.expect_tiled(left, right);
    },

    'a fullscreen window has no active hint and is tiled again': async desktop => {
        desktop.configure({ 'active-hint': true });
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        await desktop.settle();
        desktop.expect(right.has_active_hint, `Has no active hint: ${right.summary}`);

        right.make_fullscreen();
        await desktop.settle();
        desktop.expect(covers(right, monitor_area()), `Doesn't fill the monitor: ${right.summary}`);
        desktop.expect(!right.has_active_hint, `Has an active hint: ${right.summary}`);

        right.unmake_fullscreen();
        await desktop.settle();
        desktop.expect(right.has_active_hint, `Has no active hint again: ${right.summary}`);
        desktop.expect_tiled(left, right);
    },

    'an app that makes itself fullscreen, like a browser with a video, is tiled again': async desktop => {
        const left = await desktop.open_window('left');
        const { window: browser } = await desktop.open_app('browser');

        await desktop.rearrange(() => tap(Clutter.KEY_F11));
        desktop.expect(covers(browser, monitor_area()), `Doesn't fill the monitor: ${browser.summary}`);
        await desktop.rearrange(() => tap(Clutter.KEY_F11));
        desktop.expect_tiled(left, browser);
    },

    'Vim keys work as direction keys': async desktop => {
        for (const [direction, key] of Object.entries({ left: 'h', down: 'j', up: 'k', right: 'l' })) {
            desktop.configure({ [`focus-${direction}`]: [`<Super>${key}`] });
        }
        // GNOME uses Super+H and Super+L itself
        desktop.configure_gnome('org.gnome.desktop.wm.keybindings', { minimize: [] });
        desktop.configure_gnome('org.gnome.settings-daemon.plugins.media-keys', { screensaver: [] });

        const { top_left, top_right, bottom_left, bottom_right } = await open_grid(desktop);
        await desktop.focus(top_left);
        for (const [key, window] of [
            [Clutter.KEY_l, top_right],
            [Clutter.KEY_j, bottom_right],
            [Clutter.KEY_h, bottom_left],
            [Clutter.KEY_k, top_left],
        ] as const) {
            await tap(Clutter.KEY_Super_L, key);
            await desktop.settle();
            desktop.expect(window.focused, `Isn't focused: ${window.summary}`);
        }
    },

    'Super+O changes the orientation': async desktop => {
        const first = await desktop.open_window('first');
        const second = await desktop.open_window('second');
        // Turns the two windows around each other
        for (const [x, y, width, height] of [
            [0, 32, 1280, 344],
            [640, 32, 640, 688],
            [0, 376, 1280, 344],
            [0, 32, 640, 688],
        ] as const) {
            await desktop.rearrange(() => press('tile-orientation'));
            desktop.expect_tile(first, x, y, width, height);
            desktop.expect_tiled(first, second);
        }
    },

    'Super+G floats a window and tiles it again': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        await desktop.rearrange(() => press('toggle-floating'));
        desktop.expect_tiled(left);
        await desktop.rearrange(() => press('toggle-floating'));
        desktop.expect_tiled(left, right);
    },

    'the keyboard moves and resizes a floating window': async desktop => {
        const tiled = await desktop.open_window('tiled');
        const floating = await desktop.open_window('floating');
        await desktop.rearrange(() => press('toggle-floating'));
        floating.meta.move_resize_frame(true, 300, 200, 500, 300);
        await desktop.settle();

        const before = floating.frame.copy();
        await desktop.adjust(floating, 'tile-move-right', 'tile-move-down');
        const { frame: moved } = floating;
        desktop.expect(moved.x > before.x && moved.y > before.y, `Wasn't moved: ${floating.summary}`);

        const { width, height } = moved.copy();
        await desktop.adjust(floating, 'tile-resize-left', 'tile-resize-up');
        const { frame: resized } = floating;
        desktop.expect(resized.width < width && resized.height < height, `Wasn't resized: ${floating.summary}`);
        desktop.expect_tiled(tiled);
    },

    'Super+Q closes a window': async desktop => {
        const left = await desktop.open_window('left');
        await desktop.open_window('right');
        await desktop.rearrange(() => tap(Clutter.KEY_Super_L, Clutter.KEY_q));
        desktop.expect(desktop.windows.length === 1, `Still open:\n${desktop.describe()}`);
        desktop.expect_tiled(left);
    },

    'a window takes all the space if the other is minimized right after the gaps changed': known_bug(
        'the window keeps its old size',
        async desktop => {
            const stays = await desktop.open_window('stays');
            const minimized = await desktop.open_window('minimized');
            await desktop.race(async pause => {
                desktop.configure({ 'gap-inner': desktop.settings.get_gap_inner() === 2 ? 4 : 2 });
                await pause();
                minimized.minimize();
                await desktop.settle();
                desktop.expect_tiled(stays);
                minimized.unminimize();
                await desktop.settle();
                desktop.expect_tiled(stays, minimized);
            });
        },
    ),

    'new windows float while auto-tiling is off, and all are tiled when it is turned on': async desktop => {
        const first = await desktop.open_window('first');
        await press('toggle-tiling');
        await desktop.settle();
        const second = await desktop.open_window('second');
        desktop.expect(second.tile.width < 640, `Doesn't float: ${second.summary}`);

        await desktop.rearrange(() => press('toggle-tiling'));
        desktop.expect_tiled(first, second);
        const third = await desktop.open_window('third');
        desktop.expect_tiled(first, second, third);
    },

    'turning auto-tiling off and on keeps minimized windows minimized': async desktop => {
        const tiled = await desktop.open_window('tiled');
        const minimized = await desktop.open_window('minimized');
        minimized.minimize();
        await desktop.settle();
        await toggle_tiling_twice(desktop);
        desktop.expect(minimized.meta.minimized, `Isn't minimized: ${minimized.summary}`);
        desktop.expect_tiled(tiled);
    },

    'turning auto-tiling off and on keeps maximized windows maximized': known_bug(
        'turning on auto-tiling unmaximizes windows',
        async desktop => {
            await desktop.open_window('tiled');
            const maximized = await desktop.open_window('maximized');
            maximized.maximize();
            await desktop.settle();
            await toggle_tiling_twice(desktop);
            desktop.expect(covers(maximized, work_area()), `Isn't maximized: ${maximized.summary}`);
        },
    ),

    'turning auto-tiling off and on keeps fullscreen windows fullscreen': async desktop => {
        await desktop.open_window('tiled');
        const fullscreen = await desktop.open_window('fullscreen');
        fullscreen.make_fullscreen();
        await desktop.settle();
        await toggle_tiling_twice(desktop);
        desktop.expect(covers(fullscreen, monitor_area()), `Isn't fullscreen: ${fullscreen.summary}`);
    },

    'turning auto-tiling off and on keeps floating windows floating': async desktop => {
        const tiled = await desktop.open_window('tiled');
        await desktop.open_window('floating');
        await desktop.rearrange(() => press('toggle-floating'));
        await toggle_tiling_twice(desktop);
        desktop.expect_tiled(tiled);
    },
};

async function toggle_tiling_twice(desktop: Desktop) {
    await press('toggle-tiling');
    await desktop.settle();
    await press('toggle-tiling');
    await desktop.settle();
}
