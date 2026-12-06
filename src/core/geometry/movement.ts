import Mtk from 'gi://Mtk';

import { Side, xend, yend } from './geom.js';

export enum Movement {
    NONE = 0,
    MOVED = 0b1,
    GROW = 0b10,
    SHRINK = 0b100,
    LEFT = 0b1000,
    UP = 0b10000,
    RIGHT = 0b100000,
    DOWN = 0b1000000,
}

/** How a window's frame changed from `from` to `change`: which edge moved, and whether it grew or shrank */
export function calculate(from: Mtk.Rectangle, change: Mtk.Rectangle): Movement {
    const xpos = from.x == change.x;
    const ypos = from.y == change.y;

    if (xpos && ypos) {
        if (from.width == change.width) {
            if (from.height == change.height) {
                return Movement.NONE;
            } else if (from.height < change.height) {
                return Movement.GROW | Movement.DOWN;
            } else {
                return Movement.SHRINK | Movement.UP;
            }
        } else if (from.width < change.width) {
            return Movement.GROW | Movement.RIGHT;
        } else {
            return Movement.SHRINK | Movement.LEFT;
        }
    } else if (xpos) {
        if (from.height < change.height) {
            return Movement.GROW | Movement.UP;
        } else {
            return Movement.SHRINK | Movement.DOWN;
        }
    } else if (ypos) {
        if (from.width < change.width) {
            return Movement.GROW | Movement.LEFT;
        } else {
            return Movement.SHRINK | Movement.RIGHT;
        }
    } else {
        return Movement.MOVED;
    }
}

/** A side of a window that can have a neighbour */
export type EdgeSide = Exclude<Side, Side.CENTER>;

/**
 * The side that gets the space a shrinking window gives up, which is opposite the direction its edge
 * moved. If several directions are set, the first of down, up, left and right counts.
 */
function movement_to_side(movement: Movement): EdgeSide | null {
    if ((movement & Movement.DOWN) !== 0) return Side.TOP;
    if ((movement & Movement.UP) !== 0) return Side.BOTTOM;
    if ((movement & Movement.LEFT) !== 0) return Side.RIGHT;
    if ((movement & Movement.RIGHT) !== 0) return Side.LEFT;
    return null;
}

/**
 * Whether a resize of the window at `rect` may go ahead. Growing always may. Shrinking needs a
 * neighbouring window on the side the window gives space to, and is refused when that neighbour's
 * position fails the check for its side below.
 *
 * @param get_neighbour The nearest window on a side, if there's one. It's only asked about the four edges.
 */
export function movement_is_valid(
    movement: Movement,
    rect: Mtk.Rectangle,
    get_neighbour: (side: EdgeSide) => Mtk.Rectangle | null,
): boolean {
    if ((movement & Movement.SHRINK) === 0) return true;

    const side = movement_to_side(movement);
    if (side === null) return true;

    const neighbour = get_neighbour(side);
    if (neighbour === null) return false;

    switch (side) {
        case Side.TOP:
            return yend(neighbour) <= rect.y;
        case Side.BOTTOM:
            return yend(neighbour) >= rect.y;
        case Side.RIGHT:
            return xend(neighbour) >= rect.x;
        case Side.LEFT:
            return xend(neighbour) <= rect.x;
    }
}
