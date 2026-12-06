import Mtk from 'gi://Mtk';
/** Where a window goes when it's dropped onto another one, or moved next to it */

import type { MoveBy, MoveByCursor } from './forest.js';
import type { Fork } from './fork.js';

import { nearest_side, shortest_side, Side } from '../geometry/geom.js';
import { Orientation } from './orientation.js';

export enum Direction {
    Left,
    Up,
    Right,
    Down,
}

/**
 * Where a window dropped at `pointer` on `area` goes: beside it, on the side nearest to the pointer.
 * Null means into a stack with it, which only happens at the center, while stacking with the mouse.
 */
export function drop_placement(
    area: Mtk.Rectangle,
    pointer: [x: number, y: number],
    stacking_with_mouse: boolean,
): MoveByCursor | null {
    switch (nearest_side(pointer, area, stacking_with_mouse).side) {
        case Side.LEFT:
            return { orientation: Orientation.HORIZONTAL, swap: true };
        case Side.RIGHT:
            return { orientation: Orientation.HORIZONTAL, swap: false };
        case Side.TOP:
            return { orientation: Orientation.VERTICAL, swap: true };
        case Side.BOTTOM:
            return { orientation: Orientation.VERTICAL, swap: false };
        case Side.CENTER:
            return null;
    }
}

/** The direction from the window dropped onto in which a placement puts the dropped one */
export function direction_of(placement: MoveByCursor): Direction {
    if (placement.orientation === Orientation.HORIZONTAL) return placement.swap ? Direction.Left : Direction.Right;
    return placement.swap ? Direction.Up : Direction.Down;
}

/**
 * Whether a fork's sides swap, so that a window that's on its left, or not, ends up on the side
 * of `direction`
 */
export function swaps(is_left: boolean, direction: Direction): boolean {
    return is_left
        ? direction === Direction.Right || direction === Direction.Down
        : direction === Direction.Left || direction === Direction.Up;
}

/** What dropping a window onto another one does */
export type DropAction =
    /** The window leaves its stack, which the window dropped onto is in too, in the direction */
    | { kind: 'move_from_stack'; direction: Direction }
    /** The window goes next to the stack that the window dropped onto is in, in the direction */
    | { kind: 'move_alongside_stack'; direction: Direction }
    /** The window and its sibling turn to the placement's orientation, the window to its direction */
    | { kind: 'swap'; placement: MoveByCursor; direction: Direction }
    /** The window joins the tree of a lone window beside it, then turns as above */
    | { kind: 'attach_and_swap'; placement: MoveByCursor; direction: Direction }
    /** The window was dropped into its own stack, so its tree is only tiled again */
    | { kind: 'retile' }
    /** The window joins a stack with the window dropped onto, which gets tabs if it has none */
    | { kind: 'stack' }
    /** The window goes beside the window dropped onto, as the placement says */
    | { kind: 'attach'; placement: MoveByCursor };

/** What's known about a window dropped onto a target window */
export interface Drop {
    /** Where it goes beside the target, or null for into a stack with it */
    placement: MoveByCursor | null;
    /** Whether the target is in a stack, as the tree says */
    target_stacked: boolean;
    /** Whether the window is in the same stack as the target */
    same_stack: boolean;
    in_stack: boolean;
    /** Whether the window and the target share a fork */
    sibling: boolean;
    /** Whether the target is alone in its tree */
    lone_tree: boolean;
}

/** What dropping a window onto a target does */
export function drop_action(drop: Drop): DropAction {
    const { placement } = drop;
    if (placement === null) return drop.same_stack ? { kind: 'retile' } : { kind: 'stack' };

    const direction = direction_of(placement);

    if (drop.target_stacked) {
        if (drop.same_stack) return { kind: 'move_from_stack', direction };
        return drop.sibling && !drop.in_stack
            ? { kind: 'swap', placement, direction }
            : { kind: 'move_alongside_stack', direction };
    } else if (drop.sibling && !drop.in_stack) {
        return { kind: 'swap', placement, direction };
    } else if (drop.lone_tree) {
        return { kind: 'attach_and_swap', placement, direction };
    }

    return { kind: 'attach', placement };
}

/** Where a tiled window that was dropped goes, before where on its target */
export type DropTarget<W> =
    /** Nowhere, as it isn't tiled */
    | { kind: 'none' }
    /** Into the tree of the workspace under the pointer, beside its largest window, or a new tree */
    | { kind: 'workspace' }
    /** A new tree, as the workspace under the pointer has none */
    | { kind: 'new_tree' }
    /** Beside this window, or into a stack with it */
    | { kind: 'onto'; window: W };

/**
 * Where a tiled window that was dropped goes. A window dropped from the overview goes to the
 * workspace, unless it was dropped where it already is. One dropped on no tiled window goes to its
 * sibling, if both are leaves of one window, and otherwise its tree is laid out again first.
 */
export function drop_target<W>({
    via_overview,
    tiled,
    under_pointer,
    sibling,
    windowless,
}: {
    /** Whether it was dropped from the overview, and somewhere other than where it is */
    via_overview: boolean;
    tiled: boolean;
    /** The first other tiled window under the pointer */
    under_pointer: W | null;
    /** The window that shares its fork, when both are leaves of one window */
    sibling: W | null;
    /** Whether the workspace under the pointer has no tiled window yet */
    windowless: boolean;
}): { target: DropTarget<W>; retile: boolean } {
    if (via_overview) return { target: { kind: 'workspace' }, retile: false };
    if (!tiled) return { target: { kind: 'none' }, retile: false };

    const onto = under_pointer ?? sibling;
    const retile = onto === null && !windowless;

    if (windowless) return { target: { kind: 'new_tree' }, retile };
    if (onto !== null) return { target: { kind: 'onto', window: onto }, retile };
    return { target: { kind: 'workspace' }, retile };
}

/** What moving the focused window onto another window or monitor by keyboard does */
export type KeyboardMove =
    /** Into the stack of the target */
    | { kind: 'into_stack' }
    /** Swaps places with its sibling, the target */
    | { kind: 'swap_sibling' }
    /** Leaves the stack that is the left side of the fork it shares with the target */
    | { kind: 'leave_left_stack' }
    /** Beside the target, on the side it comes from */
    | { kind: 'beside' }
    /** Into the tree of the monitor */
    | { kind: 'monitor' };

/** What moving the focused window by keyboard does */
export function keyboard_move({
    onto_monitor,
    target_stacked,
    sibling_fork,
}: {
    /** Whether it moves onto a monitor rather than a window */
    onto_monitor: boolean;
    target_stacked: boolean;
    /** The fork that both windows are leaves of, if they are: whether its left side is a stack */
    sibling_fork: { left_stacked: boolean } | null;
}): KeyboardMove {
    if (onto_monitor) return { kind: 'monitor' };
    if (target_stacked) return { kind: 'into_stack' };
    if (sibling_fork) return sibling_fork.left_stacked ? { kind: 'leave_left_stack' } : { kind: 'swap_sibling' };
    return { kind: 'beside' };
}

/** The halves of a fork's area: its left and right halves, or its top and bottom if it's vertical */
function halves(fork: Fork): [Mtk.Rectangle, Mtk.Rectangle] {
    const { x, y, width, height } = fork.area;

    return fork.is_horizontal()
        ? [
              new Mtk.Rectangle({ x, y, width: width / 2, height }),
              new Mtk.Rectangle({ x: x + width / 2, y, width: width / 2, height }),
          ]
        : [
              new Mtk.Rectangle({ x, y, width, height: height / 2 }),
              new Mtk.Rectangle({ x, y: y + height / 2, width, height: height / 2 }),
          ];
}

/**
 * Orders a fork of a window and one that the keyboard moved beside it, so that the moved window is
 * on the half nearest to where it came from
 */
export function place_by_keyboard(fork: Fork, src: Mtk.Rectangle) {
    const from: [number, number] = [src.x + src.width / 2, src.y + src.height / 2];
    const [left, right] = halves(fork);

    if (shortest_side(from, left) < shortest_side(from, right)) fork.swap_branches();
}

/**
 * Turns and orders a new fork of a window and a new one beside it: as the pointer dropped the new
 * one, or as the keyboard moved it, or else with the new one on the right
 */
export function place(fork: Fork, place_by: MoveBy) {
    if ('swap' in place_by) {
        fork.set_orientation(place_by.orientation);
        if (place_by.swap) fork.swap_branches();
    } else if ('src' in place_by) {
        place_by_keyboard(fork, place_by.src);
    }
}
