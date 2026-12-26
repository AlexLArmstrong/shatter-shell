// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Direction, Input } from './input.js';
import type { TestWindow } from './window.js';

import { center, type Point, rect_of, tabs_of } from './actors.js';
import { create_virtual_device, side_of } from './input.js';
import { move_pointer } from './mouse.js';
import { record_event } from './recorder.js';
import { happens, wait_until } from './wait.js';

/** Is created with the first touch, as GNOME behaves differently once there is a touchscreen. */
let touchscreen: Clutter.VirtualInputDevice | null = null;

async function put_down(finger: number, [x, y]: Point) {
    if (!touchscreen) {
        touchscreen = create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
        // Apps only listen to touches once they know about the touchscreen
        await Scripting.sleep(500);
        // A drop would work by chance if the pointer happened to be where the finger lifts
        await move_pointer([1, global.stage.height - 1]);
    }
    record_event({ type: 'touch', finger, x, y });
    touchscreen.notify_touch_down(GLib.get_monotonic_time(), finger, x, y);
    await Scripting.sleep(60);
}

async function slide(finger: number, [x, y]: Point) {
    record_event({ type: 'touch', finger, x, y });
    touchscreen!.notify_touch_motion(GLib.get_monotonic_time(), finger, x, y);
    await Scripting.sleep(30);
}

async function lift(finger: number) {
    record_event({ type: 'touch', finger });
    touchscreen!.notify_touch_up(GLib.get_monotonic_time(), finger);
    await Scripting.sleep(60);
}

export async function tap_at(point: Point) {
    await put_down(0, point);
    await lift(0);
}

/**
 * Drags whatever is at `from`, such as a title bar, with one finger.
 *
 * The target can move during the drag, as workspaces in the overview do.
 */
export async function touch_drag(from: Point, to: Point | (() => Point)) {
    const steps = 15;
    await put_down(0, from);
    for (let i = 1; i <= steps; i += 1) {
        const [x, y] = typeof to === 'function' ? to() : to;
        const part = i / steps;
        await slide(0, [Math.round(from[0] + (x - from[0]) * part), Math.round(from[1] + (y - from[1]) * part)]);
    }
    if (typeof to === 'function') {
        // GNOME only notices a target that the finger moves on
        for (let i = 0; i < 6; i += 1) {
            const [x, y] = to();
            await slide(0, [x + (i % 2), y]);
        }
        await Scripting.sleep(100);
    }
    await lift(0);
    await wait_until(() => !global.display.is_grabbed(), 'the drag to end');
}

/** A place in the title bar that has no button and no title. */
export function title_bar({ frame }: TestWindow): Point {
    return [frame.x + Math.round(frame.width / 4), frame.y + 20];
}

export class TouchInput implements Input {
    async focus(window: TestWindow) {
        record_event({ type: 'step', text: `Focus “${window.name}” with a finger` });
        const points = window.visible ? [center(window.frame)] : tabs_of(window).map(tab => center(rect_of(tab)));
        for (const point of points) {
            await tap_at(point);
            if (await happens(() => window.focused, 1000)) return;
        }
        throw new Error(
            `Couldn't focus ${window.summary} by touching ${points.join(' or ') || 'its tab, which is missing'}`,
        );
    }

    async move(window: TestWindow, direction: Direction) {
        record_event({ type: 'step', text: `Move “${window.name}” ${direction} with a finger` });
        await touch_drag(
            title_bar(window),
            side_of(Main.layoutManager.getWorkAreaForMonitor(window.monitor), direction),
        );
    }

    async stack(window: TestWindow, onto: TestWindow) {
        record_event({ type: 'step', text: `Stack “${window.name}” onto “${onto.name}” with a finger` });
        await touch_drag(title_bar(window), center(window.frame.union(onto.frame)));
    }
}
