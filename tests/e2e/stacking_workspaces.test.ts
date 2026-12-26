// oxlint-disable no-await-in-loop

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { press_gnome } from './utils/keyboard.js';
import { drag_in_overview } from './utils/mouse.js';
import { known_bug } from './utils/tags.js';
import { wait_until } from './utils/wait.js';

interface Layout {
    outside: TestWindow;
    tabs: TestWindow[];
    minimized: TestWindow;
}

/** Fills the first workspace with a window beside a stack, and a minimized one. */
async function open_layout(desktop: Desktop): Promise<Layout> {
    const outside = await desktop.open_window('outside');
    const tabs = await desktop.open_stack('first', 'last');
    await desktop.focus(outside);
    const minimized = await desktop.open_window('minimized');
    minimized.minimize();
    await desktop.settle();
    await desktop.focus(tabs[1]!);
    await desktop.settle();
    return { outside, tabs, minimized };
}

async function expect_layout(desktop: Desktop, { outside, tabs, minimized }: Layout, workspace: number) {
    await desktop.switch_to_workspace(workspace);
    await desktop.settle();
    desktop.expect(outside.workspace === workspace, `Isn't on workspace ${workspace}: ${outside.summary}`);
    desktop.expect_stack(...tabs);
    const visible = tabs.find(tab => tab.visible);
    desktop.expect(visible?.tabs === tabs.length, `Has ${visible?.tabs} tabs: ${visible?.summary}`);
    desktop.expect(minimized.meta.minimized, `Isn't minimized: ${minimized.summary}`);
    desktop.expect_tiled(outside, ...tabs);
}

/** Checks that a stack still works, by focusing, moving and closing its tabs. */
async function expect_working_stack(desktop: Desktop, { outside, tabs }: Layout) {
    const [first, last] = tabs;
    await desktop.focus(first!);
    await desktop.settle();
    desktop.expect(first!.visible && !last!.visible, `The tab wasn't switched:\n${desktop.describe()}`);

    await desktop.adjust(outside, 'tile-move-right');
    desktop.expect_stack(outside, first!, last!);
    await desktop.close(outside);
    await desktop.settle();
    desktop.expect_stack(first!, last!);
    desktop.expect_tiled(first!, last!);
}

export const cases: Cases = {
    'the shortcut inserts a workspace before a stack': known_bug(
        'inserting a workspace mixes up the trees of the others',
        async desktop => {
            const layout = await open_layout(desktop);
            const moved = await desktop.open_window('moved');
            await press_gnome('move-to-workspace-left');
            await wait_until(() => layout.outside.workspace === 1, 'a new first workspace');
            await desktop.settle();

            desktop.expect(moved.workspace === 0, `Isn't on the new workspace: ${moved.summary}`);
            await desktop.switch_to_workspace(0);
            await desktop.settle();
            desktop.expect(moved.tabs === 0, `Has the tab bar of the other workspace: ${moved.summary}`);
            await expect_layout(desktop, layout, 1);
            await expect_working_stack(desktop, layout);
        },
    ),

    'dragging a window to a gap in the overview inserts a workspace before a stack': known_bug(
        'inserting a workspace mixes up the trees of the others',
        async desktop => {
            const layout = await open_layout(desktop);
            await desktop.switch_to_workspace(1);
            const moved = await desktop.open_window('moved');
            await desktop.open_window('stays');

            await drag_in_overview(moved, { before_workspace: 0 });
            await desktop.settle();
            desktop.expect(moved.workspace === 0, `Isn't on the new workspace: ${moved.summary}`);
            await expect_layout(desktop, layout, 1);
            await expect_working_stack(desktop, layout);
        },
    ),

    'the shortcut moves only the active tab to a new first workspace': known_bug(
        'inserting a workspace mixes up the trees of the others',
        async desktop => {
            const outside = await desktop.open_window('outside');
            const [first, second, last] = await desktop.open_stack('first', 'second', 'last');
            await press_gnome('move-to-workspace-left');
            await wait_until(() => outside.workspace === 1, 'a new first workspace');
            await desktop.settle();

            desktop.expect(last!.workspace === 0, `Isn't on the new workspace: ${last!.summary}`);
            desktop.expect(last!.tabs === 0, `Still has tabs: ${last!.summary}`);
            await desktop.switch_to_workspace(1);
            await desktop.settle();
            desktop.expect_stack(first!, second!);
            desktop.expect_tiled(outside, first!, second!);
        },
    ),

    'moving the last window off a workspace leaves no ghost': known_bug('#95', async desktop => {
        await desktop.open_stack('first', 'last');
        await desktop.switch_to_workspace(1);
        const moved = await desktop.open_window('moved');
        await press_gnome('move-to-workspace-left');
        await wait_until(() => moved.workspace === 0, 'the window to move');
        await desktop.settle();
        // Is empty now
        await desktop.switch_to_workspace(1);
        await desktop.settle();
    }),

    'a stack shows only its active tab after a workspace before it was removed': known_bug('#95', async desktop => {
        const removed = await desktop.open_window('removed');
        await desktop.switch_to_workspace(1);
        const layout = await open_layout(desktop);
        await desktop.switch_to_workspace(2);
        await desktop.open_window('current');

        await desktop.close(removed);
        await wait_until(() => layout.outside.workspace === 0, 'the empty workspace to be removed');
        await desktop.settle();
        await expect_layout(desktop, layout, 0);
        await expect_working_stack(desktop, layout);
    }),
};
