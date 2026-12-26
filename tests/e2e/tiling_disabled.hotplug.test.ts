// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases, Options } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { center, find_actors, has_style_class } from './utils/actors.js';
import { TEST_APP } from './utils/app.js';
import { press, tap } from './utils/keyboard.js';
import { super_drag } from './utils/mouse.js';
import { known_bug } from './utils/tags.js';
import { wait_until } from './utils/wait.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }] };

async function disable_tiling(desktop: Desktop) {
    await press('toggle-tiling');
    await wait_until(() => !desktop.settings.get_tile_by_default(), 'auto-tiling to be off');
}

async function place(desktop: Desktop, window: TestWindow, x: number, y: number, width = 400, height = 250) {
    window.meta.move_resize_frame(true, x, y, width, height);
    await desktop.settle();
    desktop.expect_frame(window, x, y, width, height);
}

/** Opens a floating window near each corner. */
async function open_corners(desktop: Desktop) {
    const corners: TestWindow[] = [];
    for (const [name, x, y] of [
        ['top left', 50, 80],
        ['top right', 750, 80],
        ['bottom right', 750, 420],
        ['bottom left', 50, 420],
    ] as const) {
        const window = await desktop.open_window(name);
        await place(desktop, window, x, y);
        corners.push(window);
    }
    return corners;
}

/** How many apps the dash marks as running. */
async function running_apps(): Promise<number> {
    Main.overview.show();
    await wait_until(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    await Scripting.sleep(500);
    const dots = find_actors(actor => has_style_class(actor, 'app-grid-running-dot') && actor.opacity > 0);
    Main.overview.hide();
    await wait_until(() => !Main.overview.visible, 'the overview to close');
    return dots.length;
}

export const cases: Cases = {
    'direction keys focus the window in that direction': async desktop => {
        await disable_tiling(desktop);
        const [top_left, top_right, bottom_right, bottom_left] = await open_corners(desktop);
        await desktop.focus(top_left!);
        for (const [direction, window] of [
            ['right', top_right],
            ['down', bottom_right],
            ['left', bottom_left],
            ['up', top_left],
        ] as const) {
            await press(`focus-${direction}`);
            await desktop.settle();
            desktop.expect(window!.focused, `Super+${direction} didn't focus ${window!.summary}`);
        }
    },

    'the keyboard moves and resizes windows': async desktop => {
        await disable_tiling(desktop);
        const window = await desktop.open_window('window');
        await place(desktop, window, 200, 200);
        await desktop.adjust(window, 'tile-move-right', 'tile-move-down');
        const { x, y, width, height } = window.frame.copy();
        desktop.expect(x > 200 && y > 200, `Wasn't moved: ${window.summary}`);
        await desktop.adjust(window, 'tile-resize-right', 'tile-resize-down');
        const { frame } = window;
        desktop.expect(frame.width > width && frame.height > height, `Wasn't resized: ${window.summary}`);
    },

    'the mouse moves and resizes windows': async desktop => {
        await disable_tiling(desktop);
        const window = await desktop.open_window('window');
        await place(desktop, window, 200, 200);
        await super_drag([400, 300], [500, 350]);
        await desktop.settle();
        desktop.expect_frame(window, 300, 250, 400, 250);
        await super_drag([690, 375], [790, 375], Clutter.BUTTON_MIDDLE);
        await desktop.settle();
        desktop.expect(window.frame.width >= 480, `Wasn't resized: ${window.summary}`);
    },

    'windows of different sizes swap with the keyboard': async desktop => {
        await disable_tiling(desktop);
        const small = await desktop.open_window('small');
        await place(desktop, small, 50, 200, 300, 200);
        const large = await desktop.open_window('large');
        await place(desktop, large, 700, 100, 500, 500);
        await desktop.adjust(large, 'tile-swap-left');
        desktop.expect_frame(large, 50, 200, 300, 200);
        desktop.expect_frame(small, 700, 100, 500, 500);
    },

    'Ctrl+Super+Left and Right tile a window to half of the monitor': known_bug(
        'nothing sets this shortcut',
        async desktop => {
            await disable_tiling(desktop);
            const window = await desktop.open_window('window');
            await place(desktop, window, 200, 200);
            await tap(Clutter.KEY_Control_L, Clutter.KEY_Super_L, Clutter.KEY_Left);
            await desktop.settle();
            desktop.expect_frame(window, 0, 32, 640, 688);
            await tap(Clutter.KEY_Control_L, Clutter.KEY_Super_L, Clutter.KEY_Right);
            await desktop.settle();
            desktop.expect_frame(window, 640, 32, 640, 688);
        },
    ),

    'direction keys move windows to another monitor': async desktop => {
        await desktop.add_monitor(1280, 720);
        await disable_tiling(desktop);
        const window = await desktop.open_window_on(0, 'window');
        await place(desktop, window, 850, 200);
        await desktop.adjust(window, ...Array<string>(8).fill('tile-move-right'));
        desktop.expect(window.monitor === 1, `Isn't on the other monitor: ${window.summary}`);
    },

    'the mouse moves windows to another monitor': async desktop => {
        await desktop.add_monitor(1280, 720);
        await disable_tiling(desktop);
        const window = await desktop.open_window_on(0, 'window');
        await place(desktop, window, 200, 200);
        await super_drag(center(window.frame), [1900, 400]);
        await desktop.settle();
        desktop.expect_frame(window, 1700, 275, 400, 250);
    },

    'the dash shows no running apps after all windows are closed': async desktop => {
        await disable_tiling(desktop);
        // The system can have some of its own
        const others = await running_apps();
        await desktop.open_app('one', { id: 'org.example.One' });
        await desktop.open_app('two', { id: 'org.example.Two' });
        const before = await running_apps();
        desktop.expect(before === others + 2, `The dash shows ${before} running apps instead of ${others + 2}`);
        for (const window of desktop.windows.slice()) await desktop.close(window);
        await desktop.settle();
        const after = await running_apps();
        desktop.expect(after === others, `The dash shows ${after} running apps instead of ${others}`);
    },

    'a stacked window stays on its workspace when tiling is disabled, and minimizing it hides the hint':
        async desktop => {
            desktop.configure({ 'active-hint': true });
            await disable_tiling(desktop);
            const window = await desktop.open_window('window');
            await desktop.rearrange(() => press('toggle-tiling'));
            await press('toggle-stacking-global');
            await desktop.settle();
            await desktop.switch_to_workspace(1);
            await disable_tiling(desktop);
            await desktop.settle();
            desktop.expect(!window.visible, `Is drawn on the empty workspace: ${window.summary}`);

            await desktop.switch_to_workspace(0);
            await desktop.focus(window);
            await desktop.settle();
            desktop.expect(window.has_active_hint, `Has no active hint: ${window.summary}`);
            window.minimize();
            await desktop.settle();
            desktop.expect(!window.has_active_hint, `Still has an active hint: ${window.summary}`);
        },

    'an app that is opened from the overview appears above a maximized window': async desktop => {
        const id = 'org.example.Launched';
        const folder = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(folder, 0o700);

        await disable_tiling(desktop);
        const maximized = await desktop.open_window('maximized');
        maximized.maximize();
        await desktop.settle();

        const color = desktop.pick_color();
        desktop.expect_window('launched', color);
        const command = `gjs -m ${TEST_APP} ${id} Launched ${JSON.stringify(color)}`;
        const entry = `[Desktop Entry]\nType=Application\nName=Launched\nExec=${command}\n`;
        GLib.file_set_contents(`${folder}/${id}.desktop`, entry);
        await wait_until(() => !!Shell.AppSystem.get_default().lookup_app(`${id}.desktop`), 'the app');

        await tap(Clutter.KEY_Super_L);
        await wait_until(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
        for (const key of 'launched') await tap(key.charCodeAt(0));
        await Scripting.sleep(1500);
        await tap(Clutter.KEY_Return);
        await wait_until(() => desktop.windows.length === 2, 'the window of the app');
        await wait_until(() => !Main.overview.visible, 'the overview to close');
        await desktop.settle();

        const launched = desktop.windows.at(-1)!;
        desktop.expect(launched.focused, `Isn't focused: ${launched.summary}`);
        const [top] = global.display.sort_windows_by_stacking(desktop.windows.map(({ meta }) => meta)).slice(-1);
        desktop.expect(launched.visible && top === launched.meta, `Isn't on top: ${launched.summary}`);
    },
};
