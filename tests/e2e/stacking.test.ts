// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { center, tabs_of, text_of } from './utils/actors.js';
import { press } from './utils/keyboard.js';
import { click_actor, super_drag } from './utils/mouse.js';

/** Opens a window on the left and a stack beside it. */
async function open_beside_stack(desktop: Desktop) {
    const outside = await desktop.open_window('outside');
    const [first, last] = await desktop.open_stack('first', 'last');
    return { outside, first: first!, last: last! };
}

/** Opens a stack of apps, whose tabs have different titles. */
async function open_app_stack(desktop: Desktop, ...names: string[]) {
    const tabs: TestWindow[] = [];
    for (const name of names) {
        const { window } = await desktop.open_app(name);
        tabs.push(window);
        if (tabs.length === 1) await desktop.rearrange(() => press('toggle-stacking-global'));
    }
    return tabs;
}

function titles(window: TestWindow): string {
    return tabs_of(window).map(text_of).join(' ');
}

function expect_active(desktop: Desktop, window: TestWindow, tabs: number) {
    desktop.expect(window.visible && window.focused, `Isn't the active tab: ${window.summary}`);
    desktop.expect(window.tabs === tabs, `Has ${window.tabs} tabs instead of ${tabs}: ${window.summary}`);
}

function expect_plain(desktop: Desktop, ...windows: TestWindow[]) {
    for (const window of windows) {
        desktop.expect(window.visible && window.tabs === 0, `Still has ${window.tabs} tabs: ${window.summary}`);
    }
}

export const cases: Cases = {
    'the keyboard moves a window into a stack and out again': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.adjust(outside, 'tile-move-right');
        desktop.expect_stack(outside, first, last);
        desktop.expect_tiled(outside, first, last);
        expect_active(desktop, outside, 3);

        await desktop.adjust(outside, 'tile-move-up');
        desktop.expect_stack(first, last);
        expect_plain(desktop, outside);
        desktop.expect_tiled(outside, first, last);
    },

    'the mouse moves a window into a stack and out again': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.rearrange(() => desktop.mouse.stack(outside, last));
        desktop.expect_stack(outside, first, last);
        desktop.expect_tiled(outside, first, last);

        await desktop.rearrange(() => super_drag(center(outside.frame), [20, 400]));
        desktop.expect_stack(first, last);
        expect_plain(desktop, outside);
        desktop.expect_tiled(outside, first, last);
    },

    'a tab and a window outside the stack swap repeatedly in both directions': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        for (let i = 0; i < 2; i += 1) {
            await desktop.adjust(last, 'tile-swap-left');
            expect_plain(desktop, last);
            desktop.expect_stack(first, outside);
            desktop.expect(outside.visible, `Isn't the active tab: ${outside.summary}`);

            await desktop.adjust(last, 'tile-swap-right');
            expect_plain(desktop, outside);
            desktop.expect_stack(first, last);
            desktop.expect(last.visible, `Isn't the active tab: ${last.summary}`);
            desktop.expect_tiled(outside, first, last);
        }
    },

    'closing the active tab returns to the one before it': async desktop => {
        const [first, second, last] = await desktop.open_stack('first', 'second', 'last');
        await desktop.focus(first!);
        await desktop.settle();
        await desktop.focus(last!);
        await desktop.settle();
        await desktop.close(last!);
        await desktop.settle();
        expect_active(desktop, first!, 2);
        desktop.expect_stack(first!, second!);
    },

    'a tab stays active when the keyboard moves it, until it leaves the stack': async desktop => {
        const [first, , last] = await open_app_stack(desktop, 'one', 'two', 'three');
        desktop.expect(titles(last!) === 'one two three', `The tabs are ${titles(last!)}`);

        await desktop.adjust(last!, 'tile-move-left');
        expect_active(desktop, last!, 3);
        desktop.expect(titles(last!) === 'one three two', `The tabs are ${titles(last!)}`);
        await desktop.adjust(last!, 'tile-move-right');
        expect_active(desktop, last!, 3);
        desktop.expect(titles(last!) === 'one two three', `The tabs are ${titles(last!)}`);

        await desktop.adjust(last!, 'tile-move-right');
        expect_plain(desktop, last!);
        desktop.expect(last!.tile.x === 640, `Isn't on the right: ${last!.summary}`);
        await desktop.adjust(first!, 'tile-move-left');
        desktop.expect(first!.tile.x === 0, `Isn't on the left: ${first!.summary}`);
        desktop.expect_tiled(...desktop.windows);
    },

    'the last window can be moved out of a stack': async desktop => {
        const outside = await desktop.open_window('outside');
        const [only] = await desktop.open_stack('only');
        expect_active(desktop, only!, 1);
        await desktop.adjust(only!, 'tile-move-left');
        expect_plain(desktop, only!, outside);
        desktop.expect_tiled(only!, outside);
    },

    'a stack dissolves when its second-last window is closed': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.close(last);
        await desktop.settle();
        expect_plain(desktop, first);
        desktop.expect(first.focused, `Isn't focused: ${first.summary}`);
        desktop.expect_tiled(outside, first);
    },

    'a stack dissolves when the keyboard moves its second-last window away': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.adjust(last, 'tile-move-right');
        expect_plain(desktop, first, last);
        desktop.expect_tiled(outside, first, last);
    },

    'a stack dissolves when its second-last window is dragged away': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.rearrange(() => super_drag(center(last.frame), [20, 400]));
        expect_plain(desktop, first, last);
        desktop.expect_tiled(outside, first, last);
    },

    'a stack keeps its tab bar for one window if it may not dissolve': async desktop => {
        desktop.configure({ 'dissolve-single-window-stacks': false });
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.close(last);
        await desktop.settle();
        expect_active(desktop, first, 1);
        desktop.expect_tiled(outside, first);
    },

    'a lone window gets a tab bar, and other windows can be moved into its stack': async desktop => {
        const outside = await desktop.open_window('outside');
        const [only] = await desktop.open_stack('only');
        expect_active(desktop, only!, 1);
        await desktop.adjust(outside, 'tile-move-right');
        desktop.expect_stack(outside, only!);
        expect_active(desktop, outside, 2);
    },

    'the keyboard resizes a stack': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.adjust(last, 'tile-resize-left');
        desktop.expect(last.tile.width === 576, `Isn't 576 wide: ${last.summary}`);
        desktop.expect_stack(first, last);
        desktop.expect_tiled(outside, first, last);
    },

    'the mouse resizes a stack': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        await desktop.rearrange(() => super_drag([680, 400], [488, 400], Clutter.BUTTON_MIDDLE));
        desktop.expect(last.frame.width > 750, `Didn't get wider: ${last.summary}`);
        desktop.expect_stack(first, last);
        desktop.expect_tiled(outside, first, last);
    },

    'only the tab bar of the focused stack looks focused': async desktop => {
        const { outside, last } = await open_beside_stack(desktop);
        const opacities = () => [...new Set(tabs_of(last).map(tab => tab.opacity))].join(', ');
        const focused = opacities();
        await desktop.focus(outside);
        await desktop.settle();
        desktop.expect(focused === '255' && opacities() === '128', `Opacities ${focused}, then ${opacities()}`);
    },

    'stacks stay when the screen is locked': async desktop => {
        const { outside, first, last } = await open_beside_stack(desktop);
        const before = desktop.describe();
        await desktop.lock();
        await Scripting.sleep(1000);
        await desktop.unlock();
        await desktop.settle();
        desktop.expect(desktop.describe() === before, `Was:\n${before}\nNow:\n${desktop.describe()}`);
        desktop.expect(last.tabs === 2, `Has ${last.tabs} tabs: ${last.summary}`);
        desktop.expect_tiled(outside, first, last);
    },

    'the other tabs are visible after a fullscreen app in the stack quits': async desktop => {
        const [first, second] = await desktop.open_stack('first', 'second');
        const { window, quit } = await desktop.open_app('fullscreen');
        window.make_fullscreen();
        await desktop.settle();
        quit();
        await desktop.rearrange(async () => {});
        desktop.expect_stack(first!, second!);
        desktop.expect(second!.tabs === 2, `Has ${second!.tabs} tabs: ${second!.summary}`);
        desktop.expect_tiled(first!, second!);
    },

    'clicking a tab shows it': async desktop => {
        const [first, last] = await desktop.open_stack('first', 'last');
        await desktop.rearrange(() => click_actor(tabs_of(last!)[0]!));
        expect_active(desktop, first!, 2);
    },

    'quickly switching tabs and closing one leaves no ghost': async desktop => {
        await desktop.race(async pause => {
            const [first, second, last] = await desktop.open_stack('first', 'second', 'last');
            await desktop.focus(first!);
            await pause();
            await desktop.focus(second!);
            await pause();
            await desktop.close(second!);
            await desktop.settle();
            desktop.expect_stack(first!, last!);
            await desktop.close(first!);
            await desktop.close(last!);
        });
    },

    'quickly switching tabs and moving one leaves no ghost': async desktop => {
        await desktop.race(async pause => {
            const [first, second, last] = await desktop.open_stack('first', 'second', 'last');
            await desktop.focus(first!);
            await pause();
            await desktop.focus(second!);
            await pause();
            await press('tile-enter');
            await press('tile-move-up');
            await Scripting.sleep(100);
            await press('tile-accept');
            await desktop.settle();
            desktop.expect_stack(first!, last!);
            expect_plain(desktop, second!);
            for (const window of desktop.windows.slice()) await desktop.close(window);
        });
    },
};
