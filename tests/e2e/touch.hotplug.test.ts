import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Cases, Options } from './utils/session.js';

import { center, find_actors, rect_of, tabs_of, workspace_thumbnails } from './utils/actors.js';
import { press } from './utils/keyboard.js';
import { known_bug } from './utils/tags.js';
import { tap_at, title_bar, touch_drag } from './utils/touch.js';
import { wait_until } from './utils/wait.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }] };

/** What a finger can do besides moving and stacking windows, which the tests for all inputs cover. */
export const cases: Cases = {
    'a finger moves a window to another monitor': known_bug(
        'a window that is dropped with a finger goes to where the mouse pointer is',
        async desktop => {
            await desktop.add_monitor(1280, 720);
            const moved = await desktop.open_window_on(0, 'moved');
            const other = await desktop.open_window_on(0, 'other');
            await desktop.rearrange(() => touch_drag(title_bar(moved), [1900, 400]));
            desktop.expect(moved.monitor === 1, `Isn't on the other monitor: ${moved.summary}`);
            desktop.expect_tiled(moved);
            desktop.expect_tiled(other);
        },
    ),

    'a finger resizes tiled windows': async desktop => {
        const left = await desktop.open_window('left');
        const right = await desktop.open_window('right');
        const { x, y, width, height } = left.frame;
        const edge = x + width + 2;
        const middle = y + height / 2;
        await desktop.rearrange(() => touch_drag([edge, middle], [edge - 160, middle]));
        desktop.expect(left.frame.width < width - 100, `Isn't smaller: ${left.summary}`);
        desktop.expect_tiled(left, right);
    },

    'a finger moves and resizes a floating window': async desktop => {
        const tiled = await desktop.open_window('tiled');
        const floating = await desktop.open_window('floating');
        await desktop.rearrange(() => press('toggle-floating'));
        floating.meta.move_resize_frame(true, 100, 200, 400, 300);
        await desktop.settle();

        const [x, y] = title_bar(floating);
        await desktop.rearrange(() => touch_drag([x, y], [x + 300, y + 60]));
        desktop.expect_frame(floating, 400, 260, 400, 300);

        await desktop.rearrange(() => touch_drag([803, 563], [903, 643]));
        const { width, height } = floating.frame;
        desktop.expect(width > 480 && height > 360, `Isn't larger: ${floating.summary}`);
        desktop.expect_tiled(tiled);
    },

    'a finger closes a tab': async desktop => {
        const [first, last] = await desktop.open_stack('first', 'last');
        const { x, y, width, height } = rect_of(tabs_of(last!)[0]!);
        await desktop.rearrange(() => tap_at([x + width - 12, y + height / 2]));
        await wait_until(() => desktop.windows.length === 1, `${first!.name} to be closed`);
        await desktop.settle();
        desktop.expect_tiled(last!);
    },

    'a finger drags a window to another workspace in the overview': async desktop => {
        const moved = await desktop.open_window('moved');
        const other = await desktop.open_window('other');
        await desktop.switch_to_workspace(1);
        const target = await desktop.open_window('target');
        await desktop.switch_to_workspace(0);
        await desktop.settle();

        const { overview } = Main;
        overview.show();
        await wait_until(() => overview.visible && !overview.animationInProgress, 'the overview');
        const [preview] = find_actors(
            actor =>
                actor.constructor.name === 'WindowPreview' && 'metaWindow' in actor && actor.metaWindow === moved.meta,
        );
        await touch_drag(center(rect_of(preview!)), () => center(workspace_thumbnails()[1]!));
        await wait_until(() => moved.workspace === 1, 'the window to be moved');
        overview.hide();
        await wait_until(() => !overview.visible, 'the overview to close');
        await desktop.settle();
        desktop.expect_tiled(other);
        await desktop.switch_to_workspace(1);
        await desktop.settle();
        desktop.expect_tiled(target, moved);
    },
};
