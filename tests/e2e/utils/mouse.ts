// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Direction, Input } from './input.js';
import type { TestWindow } from './window.js';

import { center, find_actors, type Point, rect_of, tabs_of, workspace_thumbnails } from './actors.js';
import { create_virtual_device, side_of } from './input.js';
import { hold, release } from './keyboard.js';
import { record_event } from './recorder.js';
import { happens, wait_until } from './wait.js';

const pointer = create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);

export async function move_pointer([x, y]: Point) {
    const arrived = () => {
        const [current_x, current_y] = global.get_pointer();
        return current_x === x && current_y === y;
    };
    // Barriers at the edges of the panel can hold it back
    for (let attempt = 0; attempt < 5 && !arrived(); attempt += 1) {
        record_event({ type: 'pointer', x, y });
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await Scripting.sleep(30);
    }
    if (!arrived()) throw new Error(`The pointer is at ${global.get_pointer().slice(0, 2)}, not at ${x},${y}`);
}

/** GNOME ignores the clicks of a new pointer for a moment. */
export async function wake_pointer() {
    const { x, y, width, height } = Main.layoutManager.primaryMonitor!;
    await move_pointer([x + Math.round(width / 2), y + Math.round(height / 2)]);
    await Scripting.sleep(500);
}

async function set_button(state: Clutter.ButtonState, button = Clutter.BUTTON_PRIMARY) {
    record_event({ type: 'button', pressed: state === Clutter.ButtonState.PRESSED });
    pointer.notify_button(GLib.get_monotonic_time(), button, state);
    await Scripting.sleep(60);
}

export async function click(point: Point) {
    await move_pointer(point);
    await set_button(Clutter.ButtonState.PRESSED);
    await set_button(Clutter.ButtonState.RELEASED);
}

export async function double_click(point: Point) {
    await click(point);
    await click(point);
}

/** Clicks an actor of the shell, such as a button. */
export function click_actor(actor: Clutter.Actor) {
    return click(center(rect_of(actor)));
}

/**
 * Drags whatever is at `from` while holding Super.
 *
 * With the primary button, this moves a window from anywhere inside it. With the middle one, it resizes the window at
 * the edge that's closest to `from`.
 */
export async function super_drag(
    from: Point,
    to: Point,
    button = Clutter.BUTTON_PRIMARY,
    before_drop?: () => Promise<void>,
) {
    const steps = 15;
    await move_pointer(from);
    await hold(Clutter.KEY_Super_L);
    await set_button(Clutter.ButtonState.PRESSED, button);
    // GNOME ignores how far the pointer moves before that
    await happens(() => global.display.is_grabbed(), 1000);
    for (let i = 1; i <= steps; i += 1) {
        await move_pointer([
            Math.round(from[0] + ((to[0] - from[0]) * i) / steps),
            Math.round(from[1] + ((to[1] - from[1]) * i) / steps),
        ]);
    }
    await before_drop?.();
    await set_button(Clutter.ButtonState.RELEASED, button);
    await release(Clutter.KEY_Super_L);
    await wait_until(() => !global.display.is_grabbed(), 'the drag to end');
}

/** Where to drop a window in the overview. */
export type OverviewTarget = { onto_workspace: number } | { before_workspace: number };

function overview_point(target: OverviewTarget): Point | null {
    const thumbnails = workspace_thumbnails();
    if ('onto_workspace' in target) {
        const thumbnail = thumbnails[target.onto_workspace];
        return thumbnail ? center(thumbnail) : null;
    }
    const next = thumbnails[target.before_workspace];
    if (!next) return null;
    const previous = thumbnails[target.before_workspace - 1];
    const x = previous ? (previous.x + previous.width + next.x) / 2 : next.x + 5;
    return [Math.round(x), center(next)[1]];
}

/**
 * Drags a window onto a workspace in the overview, or in front of one, which inserts a new workspace.
 *
 * Returns false if the overview doesn't show the window or the workspace.
 */
export async function drag_in_overview(window: TestWindow, target: OverviewTarget, pause = 0): Promise<boolean> {
    const { overview } = Main;
    overview.show();
    await wait_until(() => overview.visible && !overview.animationInProgress, 'the overview');

    // Thumbnails contain small previews of the windows too
    const [preview] = find_actors(
        actor =>
            actor.constructor.name === 'WindowPreview' && 'metaWindow' in actor && actor.metaWindow === window.meta,
    );
    const start = preview && center(rect_of(preview));
    const can_drag = !!start && window.workspace === global.workspace_manager.get_active_workspace_index();
    if (can_drag && overview_point(target)) {
        await move_pointer(start);
        await set_button(Clutter.ButtonState.PRESSED);
        await move_pointer([start[0], start[1] - 20]);
        // The thumbnails can move once the drag has started, and GNOME only notices a target that the pointer moves on
        for (let i = 0; i < 6; i += 1) {
            const [x, y] = overview_point(target) ?? start;
            await move_pointer([x + (i % 2), y]);
        }
        await Scripting.sleep(100);
        await set_button(Clutter.ButtonState.RELEASED);
        await Scripting.sleep(pause);
    }

    overview.hide();
    await wait_until(() => !overview.visible, 'the overview to close');
    return can_drag;
}

export class MouseInput implements Input {
    async focus(window: TestWindow) {
        record_event({ type: 'step', text: `Focus “${window.name}” with the mouse` });
        const points = window.visible ? [center(window.frame)] : tabs_of(window).map(tab => center(rect_of(tab)));
        for (const point of points) {
            await click(point);
            if (await happens(() => window.focused, 1000)) return;
        }
        throw new Error(
            `Couldn't focus ${window.summary} by clicking at ${points.join(' or ') || 'its tab, which is missing'}`,
        );
    }

    async move(window: TestWindow, direction: Direction) {
        record_event({ type: 'step', text: `Move “${window.name}” ${direction} with the mouse` });
        const area = Main.layoutManager.getWorkAreaForMonitor(window.monitor);
        await super_drag(center(window.frame), side_of(area, direction));
    }

    async stack(window: TestWindow, onto: TestWindow) {
        record_event({ type: 'step', text: `Stack “${window.name}” onto “${onto.name}” with the mouse` });
        // Beside the center, this would only change the sides of the two windows
        await super_drag(center(window.frame), center(window.frame.union(onto.frame)));
    }
}
