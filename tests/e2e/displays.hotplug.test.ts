// oxlint-disable no-await-in-loop

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases, Options } from './utils/session.js';

import { center } from './utils/actors.js';
import { press } from './utils/keyboard.js';
import { expect_own_workspaces, expect_same_layout, expect_undisturbed, remember_layout } from './utils/layouts.js';
import { configure_monitors } from './utils/monitors.js';
import { super_drag } from './utils/mouse.js';
import { known_bug } from './utils/tags.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }] };

/** Opens two windows on each of two monitors. */
async function open_on_two_monitors(desktop: Desktop) {
    await desktop.add_monitor(1280, 720);
    await desktop.settle();
    const stays = await desktop.open_window_on(0, 'stays');
    const moved = await desktop.open_window_on(0, 'moved');
    const left = await desktop.open_window_on(1, 'other left');
    const right = await desktop.open_window_on(1, 'other right');
    return { stays, moved, left, right };
}

export const cases: Cases = {
    'direction keys move windows to another monitor and back': async desktop => {
        const { stays, moved, left, right } = await open_on_two_monitors(desktop);
        await desktop.adjust(moved, 'tile-move-right');
        desktop.expect(moved.monitor === 1, `Isn't on the other monitor: ${moved.summary}`);
        desktop.expect_tiled(stays);
        desktop.expect_tiled(left, right, moved);

        await desktop.adjust(moved, 'tile-move-left', 'tile-move-left', 'tile-move-left');
        desktop.expect(moved.monitor === 0, `Isn't back: ${moved.summary}`);
        desktop.expect_tiled(stays, moved);
        desktop.expect_tiled(left, right);
    },

    'direction keys move windows between monitors above each other': async desktop => {
        await desktop.add_monitor(1280, 720);
        await configure_monitors(([, second]) => Object.assign(second!, { x: 0, y: 720 }));
        await desktop.settle();
        const moved = await desktop.open_window_on(0, 'moved');
        const stays = await desktop.open_window_on(0, 'stays');
        const lower = await desktop.open_window_on(1, 'lower');

        await desktop.adjust(moved, 'tile-move-down');
        desktop.expect(moved.monitor === 1, `Isn't on the lower monitor: ${moved.summary}`);
        desktop.expect_tiled(stays);
        desktop.expect_tiled(lower, moved);
    },

    'the mouse moves windows to another monitor': async desktop => {
        const { stays, moved, left, right } = await open_on_two_monitors(desktop);
        await desktop.rearrange(() => super_drag(center(moved.frame), [1300, 400]));
        desktop.expect(moved.monitor === 1, `Isn't on the other monitor: ${moved.summary}`);
        desktop.expect_tiled(stays);
        desktop.expect_tiled(left, right, moved);
    },

    'a maximized window leaves its tiling when it moves to another monitor': async desktop => {
        const { stays, moved } = await open_on_two_monitors(desktop);
        await desktop.focus(moved);
        moved.maximize();
        await desktop.settle();
        await desktop.rearrange(async () => moved.meta.move_to_monitor(1));
        desktop.expect(moved.monitor === 1, `Isn't on the other monitor: ${moved.summary}`);
        desktop.expect_tiled(stays);
    },

    'a floating window that is dropped on another monitor stays floating': async desktop => {
        const { stays, moved, left, right } = await open_on_two_monitors(desktop);
        await desktop.focus(moved);
        await desktop.rearrange(() => press('toggle-floating'));
        const { width, height } = moved.frame.copy();
        await desktop.rearrange(() => super_drag(center(moved.frame), [1900, 400]));

        desktop.expect(moved.monitor === 1, `Isn't on the other monitor: ${moved.summary}`);
        const same_size = moved.frame.width === width && moved.frame.height === height;
        desktop.expect(same_size, `Was ${width}x${height}: ${moved.summary}`);
        desktop.expect_tiled(stays);
        desktop.expect_tiled(left, right);
    },

    'windows make room for the top bar when the primary monitor changes': known_bug(
        'windows that GNOME moves off a monitor are tiled one by one',
        async desktop => {
            const { stays, moved, left, right } = await open_on_two_monitors(desktop);
            await configure_monitors(([first, second]) => {
                first!.primary = false;
                second!.primary = true;
            });
            await desktop.settle();

            const [first, second] = [0, 1].map(index => global.display.get_monitor_geometry(index));
            const { primaryMonitor } = Main.layoutManager;
            desktop.expect(primaryMonitor!.x === Math.max(first!.x, second!.x), 'The primary monitor did not change');
            desktop.expect_tiled(stays, moved);
            desktop.expect_tiled(left, right);
            desktop.expect(stays.tile.y === 0, `Doesn't use the space of the top bar: ${stays.summary}`);
            desktop.expect(left.tile.y === 32, `Doesn't make room for the top bar: ${left.summary}`);
        },
    ),

    'windows of an unplugged monitor are tiled on a workspace of the remaining one': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const { stays, moved, left, right } = await open_on_two_monitors(desktop);
            const layouts = [remember_layout(stays, moved), remember_layout(left, right)];
            await desktop.remove_monitors();
            await desktop.settle();
            expect_undisturbed(desktop, layouts[0]!);
            expect_same_layout(desktop, layouts[1]!);
            expect_own_workspaces(desktop, layouts);
        },
    ),

    'plugging in a monitor changes neither windows nor workspaces': async desktop => {
        const first = await desktop.open_window('first');
        const second = await desktop.open_window('second');
        await desktop.switch_to_workspace(1);
        const third = await desktop.open_window('third');
        const layouts = [remember_layout(first, second), remember_layout(third)];
        const { n_workspaces } = global.workspace_manager;

        await desktop.add_monitor(1920, 1080);
        await desktop.settle();
        for (const layout of layouts) expect_undisturbed(desktop, layout);
        const workspaces = global.workspace_manager.n_workspaces;
        desktop.expect(workspaces === n_workspaces, `There were ${n_workspaces} workspaces, now ${workspaces}`);
    },
};
