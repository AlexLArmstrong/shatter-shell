/**
 * The grid that windows snap to when nothing tiles them, and the steps of keyboard moves and resizes
 * between monitors and on the grid.
 *
 * Mutter keeps rectangles in whole pixels, so where a value passed through one of its rectangles,
 * the fraction is dropped here as it was there.
 */

import { contains_rect, type Rect, shortest_side } from './geom.js';
import { Direction } from './placement.js';

const whole = Math.trunc;

const round_increment = (value: number, increment: number) => Math.round(value / increment) * increment;

/**
 * The cell of the grid on a monitor: as many columns and rows of at least these sizes as fit, with
 * the cells halved across an ultrawide monitor, or down a rotated one
 */
export function grid_cell(monitor: Rect, column_size: number, row_size: number): Rect {
    const columns = Math.floor(monitor.width / column_size);
    const rows = Math.floor(monitor.height / row_size);

    let width = monitor.width / columns;
    let height = monitor.height / rows;

    // Anything above 21:9 is considered ultrawide
    if (monitor.width * 9 >= monitor.height * 21) width /= 2;

    // Anything below 9:21 is probably a rotated ultrawide
    if (monitor.height * 9 >= monitor.width * 21) height /= 2;

    return { x: monitor.x, y: monitor.y, width: whole(width), height: whole(height) };
}

/**
 * Moves and resizes `rect` by whole cells, snapped to the grid and at least one cell big. It's null
 * when the result would leave the monitors it overlaps, or overlaps none.
 *
 * @param change The cells to move by, and to grow by, as [dx, dy, dwidth, dheight]
 * @param work_areas The work area of every monitor
 */
export function grid_change(
    rect: Rect,
    cell: Rect,
    [dx, dy, dw, dh]: [number, number, number, number],
    work_areas: Iterable<Rect>,
): Rect | null {
    const changed = {
        x: whole(rect.x + dx * cell.width),
        y: whole(rect.y + dy * cell.height),
        width: whole(rect.width + dw * cell.width),
        height: whole(rect.height + dh * cell.height),
    };

    // Align to grid
    changed.x = round_increment(changed.x - cell.x, cell.width) + cell.x;
    changed.y = round_increment(changed.y - cell.y, cell.height) + cell.y;
    changed.width = Math.max(round_increment(changed.width, cell.width), cell.width);
    changed.height = Math.max(round_increment(changed.height, cell.height), cell.height);

    let min_x: number | null = null;
    let min_y: number | null = null;
    let max_x: number | null = null;
    let max_y: number | null = null;

    for (const monitor of work_areas) {
        const overlaps =
            changed.x + changed.width > monitor.x
            && changed.y + changed.height > monitor.y
            && changed.x < monitor.x + monitor.width
            && changed.y < monitor.y + monitor.height;
        if (!overlaps) continue;

        if (min_x === null || monitor.x < min_x) min_x = monitor.x;
        if (min_y === null || monitor.y < min_y) min_y = monitor.y;
        if (max_x === null || monitor.x + monitor.width > max_x) max_x = monitor.x + monitor.width;
        // The bottom is the highest of the monitors' bottoms, which keeps it on all of them
        if (max_y === null || monitor.y + monitor.height < max_y) max_y = monitor.y + monitor.height;
    }

    if (
        min_x === null
        || min_y === null
        || max_x === null
        || max_y === null
        || changed.x < min_x
        || changed.x + changed.width > max_x
        || changed.y < min_y
        || changed.y + changed.height > max_y
    ) {
        return null;
    }

    return changed;
}

/**
 * The monitor nearest to `from` in a direction: of the others that don't lie the other way, the one
 * whose nearest side is closest to the middle of `from`'s side that faces that way
 *
 * @param from The work area of the monitor to start from
 * @param monitors Every other monitor, with its work area
 */
export function nearest_monitor<M>(from: Rect, direction: Direction, monitors: Iterable<[M, Rect]>): [M, Rect] | null {
    let origin: [number, number];
    let excluded: (rect: Rect) => boolean;

    switch (direction) {
        case Direction.Up:
            origin = [from.x + from.width / 2, from.y];
            excluded = rect => rect.y > from.y;
            break;
        case Direction.Down:
            origin = [from.x + from.width / 2, from.y + from.height];
            excluded = rect => rect.y < from.y;
            break;
        case Direction.Left:
            origin = [from.x, from.y + from.height / 2];
            excluded = rect => rect.x > from.x;
            break;
        case Direction.Right:
            origin = [from.x + from.width, from.y + from.height / 2];
            excluded = rect => rect.x < from.x;
            break;
    }

    let next: [M, number, Rect] | null = null;
    for (const [monitor, work_area] of monitors) {
        if (excluded(work_area)) continue;

        const weight = shortest_side(origin, work_area);
        if (next === null || next[1] > weight) next = [monitor, weight, work_area];
    }

    return next ? [next[0], next[2]] : null;
}

/**
 * Where a keyboard move goes: the next window in that direction, unless the next monitor lies
 * between, in which case the monitor, or the monitor when there is no next window
 *
 * @param next The next window in that direction, with its monitor and frame
 * @param from_monitor The monitor of the window that moves
 * @param next_monitor The next monitor in that direction, with its work area
 */
export function window_or_monitor<W, M>(
    next: { window: W; monitor: M; rect: Rect } | null,
    from_monitor: M,
    next_monitor: [M, Rect] | null,
): W | M | null {
    if (!next) return next_monitor ? next_monitor[0] : null;
    if (!next_monitor || next.monitor === from_monitor) return next.window;
    return contains_rect(next_monitor[1], next.rect) ? next.window : next_monitor[0];
}

/**
 * The two steps by which a tiled window grows or shrinks by keyboard: the first pushes its edge that
 * way, and the second pulls its other edge along, as [dx, dy, dwidth, dheight]
 */
export function resize_steps(direction: Direction, step = 64): [Rect, Rect] {
    const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

    switch (direction) {
        case Direction.Left:
            return [at(step, 0, -step, 0), at(0, 0, -step, 0)];
        case Direction.Right:
            return [at(0, 0, step, 0), at(-step, 0, step, 0)];
        case Direction.Up:
            return [at(0, step, 0, -step), at(0, 0, 0, -step)];
        case Direction.Down:
            return [at(0, 0, 0, step), at(0, -step, 0, step)];
    }
}

/** The intersection of two rectangles, or null if they don't overlap */
function intersection(a: Rect, b: Rect): Rect | null {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x;
    const height = Math.min(a.y + a.height, b.y + b.height) - y;

    return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * A rectangle changed by one step of {@link resize_steps}, kept within `area`. What the area cuts
 * off its left or top edge, it takes off its size too.
 */
export function resize_step(rect: Rect, step: Rect, area: Rect): Rect {
    const moved = {
        x: rect.x + step.x,
        y: rect.y + step.y,
        width: rect.width + step.width,
        height: rect.height + step.height,
    };

    const clamped = intersection(moved, area) ?? moved;
    return {
        x: clamped.x,
        y: clamped.y,
        width: clamped.width - (clamped.x - moved.x),
        height: clamped.height - (clamped.y - moved.y),
    };
}

/** The cells that the keyboard moves a window that isn't tiled by, in a direction, as [dx, dy, dwidth, dheight] */
export function grid_move_cells(direction: Direction): [number, number, number, number] {
    switch (direction) {
        case Direction.Left:
            return [-1, 0, 0, 0];
        case Direction.Down:
            return [0, 1, 0, 0];
        case Direction.Up:
            return [0, -1, 0, 0];
        case Direction.Right:
            return [1, 0, 0, 0];
    }
}

/**
 * The cells that the keyboard resizes a window that isn't tiled by, in a direction: down and right
 * grow it, up and left shrink it, as [dx, dy, dwidth, dheight]
 */
export function grid_resize_cells(direction: Direction): [number, number, number, number] {
    switch (direction) {
        case Direction.Down:
            return [0, 0, 0, 1];
        case Direction.Left:
            return [0, 0, -1, 0];
        case Direction.Up:
            return [0, 0, 0, -1];
        case Direction.Right:
            return [0, 0, 1, 0];
    }
}
