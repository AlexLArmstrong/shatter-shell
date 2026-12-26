// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases, Options } from './utils/session.js';

import { center } from './utils/actors.js';
import { press } from './utils/keyboard.js';
import {
    expect_own_workspaces,
    expect_same_layout,
    expect_undisturbed,
    type Layout,
    remember_layout,
} from './utils/layouts.js';
import { configure_monitors } from './utils/monitors.js';
import { move_pointer, super_drag } from './utils/mouse.js';
import { known_bug } from './utils/tags.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }] };

/** The extension waits this long for an unplugged monitor to return. */
const DEBOUNCE = 2000;

/** Gives every monitor its own workspaces, which GNOME only does for the primary one by default. */
function use_workspaces_on_all_monitors(desktop: Desktop) {
    desktop.configure_gnome('org.gnome.mutter', { 'workspaces-only-on-primary': false });
}

/** Opens windows on the current workspace, tiled in one of four shapes. */
async function open_shape(desktop: Desktop, monitor: number, shape: number): Promise<Layout> {
    const name = `${monitor}-${shape}`;
    const first = await desktop.open_window_on(monitor, `${name} first`);
    const second = await desktop.open_window_on(monitor, `${name} second`);
    const windows: Layout['windows'] = [first, second];
    if (shape === 0) {
        await desktop.adjust(first, 'tile-resize-left', 'tile-resize-left');
    } else if (shape === 1) {
        await desktop.rearrange(() => press('tile-orientation'));
        await desktop.adjust(first, 'tile-resize-up');
    } else if (shape === 2) {
        windows.push(await desktop.open_window_on(monitor, `${name} third`));
        await desktop.adjust(second, 'tile-resize-up');
    } else {
        await desktop.focus(first);
        windows.push(await desktop.open_window_on(monitor, `${name} third`));
    }
    return remember_layout(...windows);
}

async function open_on_two_monitors(desktop: Desktop): Promise<[Layout, Layout]> {
    await desktop.add_monitor(1920, 1080);
    await desktop.settle();
    return [await open_shape(desktop, 0, 0), await open_shape(desktop, 1, 2)];
}

/** Visits every layout, where only its own windows may be drawn. */
async function expect_all_tiled(desktop: Desktop, layouts: Layout[]) {
    for (const { windows } of layouts) {
        await desktop.switch_to_workspace(windows[0].workspace);
        await desktop.settle();
        desktop.expect_tiled(...windows);
        for (const window of windows) desktop.expect(window.visible, `Is hidden: ${window.summary}`);
    }
}

async function expect_kept(desktop: Desktop, layouts: Layout[]) {
    for (const layout of layouts) expect_same_layout(desktop, layout);
    expect_own_workspaces(desktop, layouts);
    await expect_all_tiled(desktop, layouts);
}

export const cases: Cases = {
    'four workspaces of an unplugged monitor follow the four of the other': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            use_workspaces_on_all_monitors(desktop);
            await desktop.add_monitor(1920, 1080);
            await desktop.settle();
            const kept: Layout[] = [];
            const moved: Layout[] = [];
            for (let i = 0; i < 4; i += 1) {
                await desktop.switch_to_workspace(i);
                kept.push(await open_shape(desktop, 0, i));
                moved.push(await open_shape(desktop, 1, 3 - i));
            }

            await desktop.remove_monitors();
            await desktop.settle();
            for (const layout of kept) expect_undisturbed(desktop, layout);
            moved.forEach(({ windows: [window] }, i) => {
                desktop.expect(window.workspace === 4 + i, `Isn't on workspace ${4 + i}: ${window.summary}`);
            });
            await expect_kept(desktop, [...kept, ...moved]);
        },
    ),

    'one layout on each of two monitors gets a workspace each': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const layouts = await open_on_two_monitors(desktop);
            await desktop.remove_monitors();
            await desktop.settle();
            const workspaces = layouts.map(({ windows: [window] }) => window.workspace);
            desktop.expect(workspaces.join() === '0,1', `The layouts are on the workspaces ${workspaces.join()}`);
            await expect_kept(desktop, layouts);
        },
    ),

    'unplugging the primary monitor keeps the layouts and moves the top bar': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const layouts = await open_on_two_monitors(desktop);
            await desktop.remove_monitors(0);
            await desktop.settle();
            desktop.expect(Main.layoutManager.primaryMonitor!.width === 1920, "The top bar didn't move");
            await expect_kept(desktop, layouts);
        },
    ),

    'a monitor that is plugged in again before its windows move gets them back': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            await desktop.add_monitor(1920, 1080);
            await desktop.settle();
            const layouts = [await open_shape(desktop, 0, 0), await open_shape(desktop, 1, 2)];
            const { n_workspaces } = global.workspace_manager;
            for (const delay of [100, 1000, DEBOUNCE - 300]) {
                await desktop.remove_monitors();
                await Scripting.sleep(delay);
                await desktop.add_monitor(1920, 1080);
                await desktop.settle();
                for (const layout of layouts) {
                    const [window] = layout.windows;
                    const back = window.monitor === layout.monitor && window.workspace === layout.workspace;
                    desktop.expect(back, `Isn't back after ${delay} ms: ${window.summary}`);
                    expect_same_layout(desktop, layout);
                }
                const workspaces = global.workspace_manager.n_workspaces;
                desktop.expect(workspaces === n_workspaces, `${workspaces} workspaces after ${delay} ms`);
            }
        },
    ),

    'a monitor that is plugged in again while its windows move leaves no duplicate workspace': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const layouts = await open_on_two_monitors(desktop);
            for (const delay of [DEBOUNCE, DEBOUNCE + 300, DEBOUNCE + 800]) {
                await desktop.remove_monitors();
                await Scripting.sleep(delay);
                await desktop.add_monitor(1920, 1080);
                await desktop.settle();
                await expect_kept(desktop, layouts);
                const workspaces = global.workspace_manager.n_workspaces;
                const used = new Set(desktop.windows.map(window => window.workspace)).size;
                desktop.expect(workspaces === used + 1, `${workspaces} workspaces for ${used} after ${delay} ms`);
            }
        },
    ),

    'unplugging two of three monitors at once keeps all layouts': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            await desktop.add_monitor(1920, 1080);
            await desktop.add_monitor(1024, 768);
            await desktop.settle();
            const layouts = [
                await open_shape(desktop, 0, 0),
                await open_shape(desktop, 1, 2),
                await open_shape(desktop, 2, 1),
            ];
            await desktop.remove_monitors(1, 2);
            await desktop.settle();
            await expect_kept(desktop, layouts);
        },
    ),

    'monitors that swap sides keep their windows': async desktop => {
        const layouts = await open_on_two_monitors(desktop);
        await configure_monitors(([first, second]) => {
            first!.x = 1920;
            second!.x = 0;
        });
        await desktop.settle();
        for (const layout of layouts) {
            const [window] = layout.windows;
            const { width } = global.display.get_monitor_geometry(window.monitor);
            const old_width = layout.area.width;
            desktop.expect(width === old_width, `Is on a monitor of ${width}, not ${old_width}: ${window.summary}`);
            desktop.expect(window.workspace === layout.workspace, `Changed its workspace: ${window.summary}`);
            expect_same_layout(desktop, layout);
        }
    },

    'another resolution keeps the layouts and adds no workspace': async desktop => {
        const layouts = await open_on_two_monitors(desktop);
        const { n_workspaces } = global.workspace_manager;
        // A test monitor has one mode, but scaling it changes its size for windows the same way
        await configure_monitors(([, second]) => Object.assign(second!, { scale: 2 }));
        await desktop.settle();
        desktop.expect(global.display.get_monitor_geometry(1).width === 960, "The size didn't change");
        for (const layout of layouts) expect_undisturbed(desktop, layout);
        const workspaces = global.workspace_manager.n_workspaces;
        desktop.expect(workspaces === n_workspaces, `There were ${n_workspaces} workspaces, now ${workspaces}`);
    },

    'unplugging a monitor without windows changes nothing': async desktop => {
        await desktop.add_monitor(1920, 1080);
        await desktop.settle();
        const layout = await open_shape(desktop, 0, 2);
        const { n_workspaces } = global.workspace_manager;
        await desktop.remove_monitors();
        await desktop.settle();
        expect_undisturbed(desktop, layout);
        const workspaces = global.workspace_manager.n_workspaces;
        desktop.expect(workspaces === n_workspaces, `There were ${n_workspaces} workspaces, now ${workspaces}`);
    },

    'with workspaces only on the primary monitor, layouts move to free workspaces': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            await desktop.add_monitor(1920, 1080);
            await desktop.add_monitor(1024, 768);
            await desktop.settle();
            const layouts = [await open_shape(desktop, 0, 0)];
            await desktop.switch_to_workspace(1);
            layouts.push(await open_shape(desktop, 0, 1), await open_shape(desktop, 1, 2));
            await desktop.switch_to_workspace(0);
            layouts.push(await open_shape(desktop, 2, 3));

            await desktop.remove_monitors();
            await desktop.remove_monitors();
            await desktop.settle();
            expect_undisturbed(desktop, layouts[0]!);
            expect_undisturbed(desktop, layouts[1]!);
            await expect_kept(desktop, layouts);
        },
    ),

    'a floating window does not take a workspace when its monitor is unplugged': async desktop => {
        await desktop.add_monitor(1280, 720);
        await desktop.settle();
        const layout = await open_shape(desktop, 0, 0);
        const floating = await desktop.open_window_on(1, 'floating');
        await desktop.rearrange(() => press('toggle-floating'));
        const { width, height } = floating.frame.copy();
        const { n_workspaces } = global.workspace_manager;

        await desktop.remove_monitors();
        await desktop.settle();
        expect_undisturbed(desktop, layout);
        const same_size = floating.frame.width === width && floating.frame.height === height;
        desktop.expect(same_size, `Was ${width}x${height}: ${floating.summary}`);
        const workspaces = global.workspace_manager.n_workspaces;
        desktop.expect(workspaces === n_workspaces, `There were ${n_workspaces} workspaces, now ${workspaces}`);
    },

    'a drag ends normally when another monitor is unplugged during it': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const layouts = await open_on_two_monitors(desktop);
            const [first, second = first] = layouts[0].windows;
            // Drops the window where it was
            const start = center(first.frame);
            await super_drag(start, [start[0] + 30, start[1] + 30], Clutter.BUTTON_PRIMARY, async () => {
                await desktop.remove_monitors();
                await move_pointer(start);
            });
            await desktop.settle();
            desktop.expect_tiled(first, second);
            expect_same_layout(desktop, layouts[1]);
            expect_own_workspaces(desktop, layouts);
        },
    ),

    'resizing ends normally when another monitor is unplugged during it': known_bug(
        'windows of an unplugged monitor are tiled one by one',
        async desktop => {
            const layouts = await open_on_two_monitors(desktop);
            const [first, second = first] = layouts[0].windows;
            const { width } = first.frame;
            await super_drag([width + 60, 400], [width - 140, 400], Clutter.BUTTON_MIDDLE, () =>
                desktop.remove_monitors(),
            );
            await desktop.settle();
            desktop.expect(first.frame.width < width - 60, `Is still ${width} wide: ${first.summary}`);
            desktop.expect_tiled(first, second);
            expect_same_layout(desktop, layouts[1]);
            expect_own_workspaces(desktop, layouts);
        },
    ),
};
