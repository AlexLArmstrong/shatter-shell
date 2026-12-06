import Mtk from 'gi://Mtk';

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

export function direction_of(placement: MoveByCursor): Direction {
    if (placement.orientation === Orientation.HORIZONTAL) return placement.swap ? Direction.Left : Direction.Right;
    return placement.swap ? Direction.Up : Direction.Down;
}

export function swaps(is_left: boolean, direction: Direction): boolean {
    return is_left
        ? direction === Direction.Right || direction === Direction.Down
        : direction === Direction.Left || direction === Direction.Up;
}

export type DropAction =
    | { kind: 'move_from_stack'; direction: Direction }
    | { kind: 'move_alongside_stack'; direction: Direction }
    | { kind: 'swap'; placement: MoveByCursor; direction: Direction }
    | { kind: 'attach_and_swap'; placement: MoveByCursor; direction: Direction }
    | { kind: 'retile' }
    | { kind: 'stack' }
    | { kind: 'attach'; placement: MoveByCursor };

export interface Drop {
    placement: MoveByCursor | null;
    target_stacked: boolean;
    same_stack: boolean;
    in_stack: boolean;
    sibling: boolean;
    lone_tree: boolean;
}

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

export type DropTarget<W> =
    | { kind: 'none' }
    | { kind: 'workspace' }
    | { kind: 'new_tree' }
    | { kind: 'onto'; window: W };

export function drop_target<W>({
    via_overview,
    tiled,
    under_pointer,
    sibling,
    windowless,
}: {
    via_overview: boolean;
    tiled: boolean;
    under_pointer: W | null;
    sibling: W | null;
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

export type KeyboardMove =
    | { kind: 'into_stack' }
    | { kind: 'swap_sibling' }
    | { kind: 'leave_left_stack' }
    | { kind: 'beside' }
    | { kind: 'monitor' };

export function keyboard_move({
    onto_monitor,
    target_stacked,
    sibling_fork,
}: {
    onto_monitor: boolean;
    target_stacked: boolean;
    sibling_fork: { left_stacked: boolean } | null;
}): KeyboardMove {
    if (onto_monitor) return { kind: 'monitor' };
    if (target_stacked) return { kind: 'into_stack' };
    if (sibling_fork) return sibling_fork.left_stacked ? { kind: 'leave_left_stack' } : { kind: 'swap_sibling' };
    return { kind: 'beside' };
}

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

export function place_by_keyboard(fork: Fork, src: Mtk.Rectangle) {
    const from: [number, number] = [src.x + src.width / 2, src.y + src.height / 2];
    const [left, right] = halves(fork);

    if (shortest_side(from, left) < shortest_side(from, right)) fork.swap_branches();
}

export function place(fork: Fork, place_by: MoveBy) {
    if ('swap' in place_by) {
        fork.set_orientation(place_by.orientation);
        if (place_by.swap) fork.swap_branches();
    } else if ('src' in place_by) {
        place_by_keyboard(fork, place_by.src);
    }
}
