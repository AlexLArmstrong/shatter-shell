// oxlint-disable no-await-in-loop

import type { Desktop } from './utils/desktop.js';
import type { Cases } from './utils/session.js';

import { press, press_gnome } from './utils/keyboard.js';
import { drag_in_overview } from './utils/mouse.js';
import { wait_until } from './utils/wait.js';

export const cases: Cases = {
    'the keyboard moves a window to another workspace, and both are tiled again': async desktop => {
        const first = await desktop.open_window('first');
        const second = await desktop.open_window('second');
        const moved = await desktop.open_window('moved');
        await desktop.switch_to_workspace(1);
        const other = await desktop.open_window('other');
        await desktop.switch_to_workspace(0);
        await desktop.focus(moved);
        // GNOME ignores its shortcuts while it animates the switch
        await desktop.settle();

        await press_gnome('move-to-workspace-right');
        await wait_until(() => moved.workspace === 1, 'the window to move');
        await desktop.settle();
        desktop.expect_tiled(first, second);
        desktop.expect_tiled(other, moved);
    },

    'the mouse moves a window to another workspace, and both are tiled again': async desktop => {
        const first = await desktop.open_window('first');
        const second = await desktop.open_window('second');
        const moved = await desktop.open_window('moved');
        await desktop.switch_to_workspace(1);
        const other = await desktop.open_window('other');
        await desktop.switch_to_workspace(0);
        await desktop.settle();

        await drag_in_overview(moved, { onto_workspace: 1 });
        await desktop.settle();
        desktop.expect(moved.workspace === 1, `Wasn't moved: ${moved.summary}`);
        desktop.expect_tiled(first, second);
        desktop.expect_tiled(other, moved);
    },

    'a window can be moved between two workspaces': async desktop => {
        const stays = await desktop.open_window('stays');
        const moved = await desktop.open_window('moved');
        await desktop.switch_to_workspace(1);
        const other = await desktop.open_window('other');
        await desktop.switch_to_workspace(0);
        await desktop.settle();

        await drag_in_overview(moved, { before_workspace: 1 });
        await desktop.settle();
        desktop.expect(moved.workspace === 1 && other.workspace === 2, `Not between:\n${desktop.describe()}`);
        desktop.expect_tiled(stays);
        desktop.expect_tiled(moved);
        desktop.expect_tiled(other);
    },

    'the active hint follows a window to another workspace and back': async desktop => {
        desktop.configure({ 'active-hint': true });
        const window = await desktop.open_window('window');
        await desktop.open_window('other');
        await desktop.focus(window);
        await desktop.settle();
        desktop.expect(window.has_active_hint, `Has no active hint at first: ${window.summary}`);
        for (const direction of ['right', 'left']) {
            await press_gnome(`move-to-workspace-${direction}`);
            await desktop.settle();
            desktop.expect(window.has_active_hint, `Has no active hint after moving ${direction}: ${window.summary}`);
        }
    },

    'a floating window moves to another workspace and stays floating': async desktop => {
        await desktop.open_window('tiled');
        const floating = await desktop.open_window('floating');
        await desktop.rearrange(() => press('toggle-floating'));
        const before = floating.frame.copy();
        await press_gnome('move-to-workspace-right');
        await wait_until(() => floating.workspace === 1, 'the window to move');
        await desktop.settle();
        desktop.expect(floating.frame.equal(before), `Doesn't float in the same place: ${floating.summary}`);
    },

    'the third workspace stays tiled when it becomes the second': async desktop => {
        const first = await desktop.open_window('first');
        await desktop.switch_to_workspace(1);
        const removed = await desktop.open_window('removed');
        await desktop.switch_to_workspace(2);
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');

        await desktop.close(removed);
        await wait_until(() => left.workspace === 1, 'the empty workspace to be removed');
        await desktop.settle();
        desktop.expect_tiled(first);
        desktop.expect_tiled(left, right);
        const added = await desktop.open_window('added');
        desktop.expect_tiled(left, right, added);

        // Drops a window onto another one, which has to be found on the renumbered workspace
        await desktop.rearrange(() => desktop.mouse.move(added, 'left'));
        desktop.expect_tiled(left, right, added);
    },

    'reordered workspaces stay tiled together': async desktop => {
        await expect_reordering_works(desktop);
    },

    'reordered static workspaces stay tiled together': async desktop => {
        desktop.configure_gnome('org.gnome.mutter', { 'dynamic-workspaces': false });
        desktop.configure_gnome('org.gnome.desktop.wm.preferences', { 'num-workspaces': 4 });
        await wait_until(() => global.workspace_manager.n_workspaces === 4, 'four workspaces');
        await expect_reordering_works(desktop);
    },
};

async function expect_reordering_works(desktop: Desktop) {
    const first = await desktop.open_window('first');
    const first_too = await desktop.open_window('first too');
    await desktop.switch_to_workspace(1);
    const second = await desktop.open_window('second');
    await desktop.switch_to_workspace(2);
    const third = await desktop.open_window('third');

    const { workspace_manager } = global;
    workspace_manager.reorder_workspace(workspace_manager.get_workspace_by_index(0)!, 2);
    await desktop.settle();
    desktop.expect(first.workspace === 2 && third.workspace === 1, `Not reordered:\n${desktop.describe()}`);

    await desktop.switch_to_workspace(2);
    const added = await desktop.open_window('added');
    desktop.expect_tiled(first, first_too, added);
    desktop.expect_tiled(second);
    desktop.expect_tiled(third);

    // Drops a window onto another one, which has to be found on the reordered workspace
    await desktop.rearrange(() => desktop.mouse.move(added, 'left'));
    desktop.expect_tiled(first, first_too, added);
}
