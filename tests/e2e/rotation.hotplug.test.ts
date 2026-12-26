// oxlint-disable no-await-in-loop

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases, Options } from './utils/session.js';

import { press } from './utils/keyboard.js';
import { expect_same_layout, expect_undisturbed, remember_layout } from './utils/layouts.js';
import { known_bug } from './utils/tags.js';

/** The size of a tablet that is held sideways. */
export const options: Options = { monitors: [{ width: 1280, height: 800 }] };

const TURNS = [90, 180, 270, 0] as const;

/** Opens a window beside two others that share the right half. */
async function open_three(desktop: Desktop) {
    const left = await desktop.open_window('left');
    const top_right = await desktop.open_window('top right');
    const bottom_right = await desktop.open_window('bottom right');
    return [left, top_right, bottom_right] as const;
}

export const cases: Cases = {
    'windows stay tiled in every orientation, and return to where they were': async desktop => {
        const windows = await open_three(desktop);
        await desktop.adjust(windows[0], 'tile-resize-left');
        const layout = remember_layout(...windows);
        for (const degrees of TURNS) {
            await desktop.rotate(degrees);
            await desktop.settle();
            desktop.expect_tiled(...windows);
            expect_same_layout(desktop, layout);
        }
        const same = windows.every((window, i) => window.tile.equal(layout.tiles[i]!));
        desktop.expect(same, `Not where they were:\n${desktop.describe()}`);
    },

    'a stack stays together': async desktop => {
        const outside = await desktop.open_window('outside');
        const [first, last] = await desktop.open_stack('first', 'last');
        for (const degrees of TURNS) {
            await desktop.rotate(degrees);
            await desktop.settle();
            desktop.expect_stack(first!, last!);
            desktop.expect(last!.tabs === 2, `Has ${last!.tabs} tabs: ${last!.summary}`);
            desktop.expect_tiled(outside, first!, last!);
        }
    },

    'windows on other workspaces are tiled too': async desktop => {
        const layouts = [remember_layout(...(await open_three(desktop)))];
        await desktop.switch_to_workspace(1);
        layouts.push(remember_layout(await desktop.open_window('first'), await desktop.open_window('second')));

        await desktop.rotate(90);
        await desktop.settle();
        for (const layout of layouts) {
            expect_undisturbed(desktop, layout);
            await desktop.switch_to_workspace(layout.workspace);
            await desktop.settle();
            desktop.expect_tiled(...layout.windows);
        }
    },

    'windows that open on an upright screen are tiled below each other': async desktop => {
        await desktop.rotate(90);
        await desktop.settle();
        const top = await desktop.open_window('top');
        const bottom = await desktop.open_window('bottom');
        desktop.expect_tiled(top, bottom);
        desktop.expect(bottom.tile.width === 800, `Isn't as wide as the screen: ${bottom.summary}`);
        desktop.expect(top.frame.y < bottom.frame.y, `Isn't at the top: ${top.summary}`);
    },

    'a floating window stays on the screen': async desktop => {
        const tiled = await desktop.open_window('tiled');
        const floating = await desktop.open_window('floating');
        await desktop.rearrange(() => press('toggle-floating'));
        floating.meta.move_resize_frame(true, 860, 480, 400, 300);
        await desktop.settle();

        for (const degrees of TURNS) {
            await desktop.rotate(degrees);
            await desktop.settle();
            const screen = global.display.get_monitor_geometry(0);
            desktop.expect(screen.contains_rect(floating.frame), `At ${degrees}°, isn't visible: ${floating.summary}`);
            desktop.expect(floating.frame.width === 400, `Has another size: ${floating.summary}`);
            desktop.expect_tiled(tiled);
        }
    },

    'a maximized window stays maximized': known_bug('tiling windows again restores their size', async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        right.maximize();
        await desktop.settle();
        await desktop.rotate(90);
        await desktop.settle();
        const area = Main.layoutManager.getWorkAreaForMonitor(0);
        desktop.expect(right.frame.equal(area), `Isn't maximized: ${right.summary}`);
        right.unmaximize();
        await desktop.settle();
        desktop.expect_tiled(left, right);
    }),

    'a fullscreen window stays fullscreen': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        right.make_fullscreen();
        await desktop.settle();
        await desktop.rotate(90);
        await desktop.settle();
        const screen = global.display.get_monitor_geometry(0);
        desktop.expect(right.frame.equal(screen), `Isn't fullscreen: ${right.summary}`);
        right.unmake_fullscreen();
        await desktop.settle();
        desktop.expect_tiled(left, right);
    },

    'windows are tiled after the screen was turned while it was locked': async desktop => {
        const windows = await open_three(desktop);
        const layout = remember_layout(...windows);
        await desktop.lock();
        await desktop.rotate(90);
        await desktop.unlock();
        await desktop.settle();
        desktop.expect_tiled(...windows);
        expect_undisturbed(desktop, layout);
    },

    'turning the screen again before the windows are tiled': async desktop => {
        const windows = await open_three(desktop);
        const layout = remember_layout(...windows);
        await desktop.race(async pause => {
            await desktop.rotate(90);
            await pause();
            await desktop.rotate(180);
            await pause();
            await desktop.rotate(270);
            await pause();
            await desktop.rotate(0);
            await desktop.settle();
            desktop.expect_tiled(...windows);
            expect_undisturbed(desktop, layout);
        });
    },

    'a finger reaches the right window on a turned screen': async desktop => {
        const windows = await open_three(desktop);
        for (const degrees of [90, 270] as const) {
            await desktop.rotate(degrees);
            await desktop.settle();
            for (const window of windows) {
                await desktop.touch.focus(window);
                await desktop.settle();
            }
        }
    },

    'windows on another monitor stay as they are': async desktop => {
        await desktop.add_monitor(1920, 1080);
        await desktop.settle();
        const tablet = remember_layout(
            await desktop.open_window_on(0, 'tablet first'),
            await desktop.open_window_on(0, 'tablet second'),
        );
        const other = remember_layout(
            await desktop.open_window_on(1, 'other first'),
            await desktop.open_window_on(1, 'other second'),
        );
        for (const degrees of TURNS) {
            await desktop.rotate(degrees);
            await desktop.settle();
            for (const layout of [tablet, other]) {
                expect_undisturbed(desktop, layout);
                desktop.expect_tiled(...layout.windows);
            }
        }
    },
};
