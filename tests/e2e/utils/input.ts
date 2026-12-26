import type Mtk from 'gi://Mtk';

import Clutter from 'gi://Clutter';

import type { Point } from './actors.js';
import type { TestWindow } from './window.js';

import { center } from './actors.js';

export type InputName = 'keyboard' | 'mouse' | 'touch';
export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * How the user does something.
 *
 * Each input has to do it the way a user would, and throw if it doesn't work. It must not fall back to calling Mutter,
 * or a test could pass although the input is broken.
 */
export interface Input {
    focus(window: TestWindow): Promise<void>;
    /** Moves a tiled window to that side of its neighbor. */
    move(window: TestWindow, direction: Direction): Promise<void>;
    /** Puts two windows that share a split into one stack. */
    stack(window: TestWindow, onto: TestWindow): Promise<void>;
}

/** Where to drop a window to move it to that side of an area. */
export function side_of(area: Mtk.Rectangle, direction: Direction): Point {
    const [x, y] = center(area);
    const margin = 20;
    const sides: Record<Direction, Point> = {
        left: [area.x + margin, y],
        right: [area.x + area.width - margin, y],
        up: [x, area.y + margin],
        down: [x, area.y + area.height - margin],
    };
    return sides[direction];
}

export function create_virtual_device(type: Clutter.InputDeviceType): Clutter.VirtualInputDevice {
    return global.stage.context.get_backend().get_default_seat().create_virtual_device(type);
}
