import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';
import type { TestWindow } from './utils/window.js';

import { center, find_actors, rect_of, text_of } from './utils/actors.js';
import { tap } from './utils/keyboard.js';
import { click, click_actor } from './utils/mouse.js';
import { wait_until } from './utils/wait.js';

/** Finds the innermost actor that reacts to clicks and shows this text. */
function find_button(text: string): Clutter.Actor | undefined {
    return find_actors(actor => actor instanceof St.Widget && actor.reactive && text_of(actor) === text).at(-1);
}

async function click_button(text: string) {
    await wait_until(() => !!find_button(text), `the button ${text}`);
    // It may still be moving into place
    await Scripting.sleep(500);
    await click_actor(find_button(text)!);
}

/** Adds an exception for a window like a user does, from the menu in the top bar. */
async function add_exception(desktop: Desktop, window: TestWindow, button: string) {
    const count = desktop.windows.length;
    desktop.expect_window('exceptions');
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    await click_actor(Main.panel.statusArea['shatter-shell'] as Clutter.Actor);
    await click_button('Floating window exceptions');
    await wait_until(() => desktop.windows.length > count, 'the exceptions dialog');
    const dialog = desktop.windows.at(-1)!;
    await desktop.focus(dialog);
    await Scripting.sleep(1000);

    // The button that has the focus, "New exception", lets the user pick a window in the overview
    await tap(Clutter.KEY_Return);
    await wait_until(() => Main.overview.visible && !Main.overview.animationInProgress, 'the overview');
    const [preview] = find_actors(
        actor =>
            actor.constructor.name === 'WindowPreview' && 'metaWindow' in actor && actor.metaWindow === window.meta,
    );
    await click(center(rect_of(preview!)));

    // The exceptions dialog opens again after this one
    const reopened = desktop.windows.length;
    await wait_until(() => !!find_button(button), 'the question what to add');
    desktop.expect_window('exceptions again');
    await click_button(button);
    await wait_until(() => desktop.windows.length > reopened || !desktop.windows.includes(dialog), 'the dialog again');
    await Scripting.sleep(1000);
    await desktop.close(desktop.windows.at(-1)!);
    await desktop.settle();
}

let last_id = 0;
/** Returns the ID of an app that has no exception yet, as they stay when a test runs again. */
function next_id(): string {
    last_id += 1;
    return `org.example.App${last_id}`;
}

export const cases: Cases = {
    'a window with an exception floats, also after it was opened again': async desktop => {
        const id = next_id();
        const tiled = await desktop.open_window('tiled');
        const { window } = await desktop.open_app('window', { id, title: 'One' });
        desktop.expect_tiled(tiled, window);

        await add_exception(desktop, window, 'Current Window Only');
        desktop.expect_tiled(tiled);
        await desktop.close(window);
        const { window: again } = await desktop.open_app('again', { id, title: 'One' });
        desktop.expect(again.tile.width < 640, `Doesn't float: ${again.summary}`);
        desktop.expect_tiled(tiled);

        // Only that window has the exception, not the whole app
        await desktop.close(again);
        const { window: other } = await desktop.open_app('other', { id, title: 'Two' });
        desktop.expect_tiled(tiled, other);
    },

    'all windows of an app with an exception float, also after it was opened again': async desktop => {
        const id = next_id();
        const tiled = await desktop.open_window('tiled');
        const { window } = await desktop.open_app('window', { id, title: 'One' });
        desktop.expect_tiled(tiled, window);

        await add_exception(desktop, window, "This App's Windows");
        desktop.expect_tiled(tiled);
        await desktop.close(window);
        const { window: other } = await desktop.open_app('other', { id, title: 'Two' });
        desktop.expect(other.tile.width < 640, `Doesn't float: ${other.summary}`);
        desktop.expect_tiled(tiled);
    },
};
