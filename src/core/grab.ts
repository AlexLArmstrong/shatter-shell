/**
 * The user grabbing a window with the mouse or keyboard, to move or resize it: what the drop means,
 * and where the overlay previews it. The GNOME side connects the grab signals, finds what's under the
 * pointer, and carries out the outcome.
 */

import type { WindowHandle } from './window_handle.js';

import { nearest_side, overlay_area, type Rect, Side } from './geom.js';
import { calculate, Movement } from './movement.js';

/** How a window is grabbed */
export enum GrabKind {
    /** Moved with the mouse */
    Move,
    /** Moved with the keyboard */
    KeyboardMove,
    /** Resized, with the mouse or the keyboard */
    Resize,
    /** Dragged in the overview */
    Overview,
}

/** What dropping a grabbed window means for it */
export type GrabOutcome =
    /** Nothing changes */
    | { kind: 'none' }
    /** The window was dropped by another grab than the one that started, which shouldn't happen */
    | { kind: 'not_grabbed' }
    /** The window was minimized while grabbed */
    | { kind: 'minimized' }
    /** The window goes back to its place in its tree */
    | { kind: 'reflow' }
    /** The window goes where it was dropped, in whichever tree is there */
    | { kind: 'drop'; other_monitor: boolean }
    /** The window's tree resizes it, as its frame changed by `movement` */
    | { kind: 'resize'; movement: Movement }
    /** The window snaps to the grid */
    | { kind: 'snap' };

/** Where the window was dropped, and what's around it, as the GNOME side sees it */
export interface Drop {
    kind: GrabKind;
    minimized: boolean;
    maximized: boolean;
    /** Whether the auto-tiler is on */
    tiling: boolean;
    /** Whether the window is in a tree */
    tiled: boolean;
    /** Whether the window is on another monitor than its tree */
    other_monitor: boolean;
    /** Whether the pointer is in the work area of the window's monitor */
    pointer_in_work_area: boolean;
    pointer: [x: number, y: number];
    snap_to_grid: boolean;
}

/** Where the dragged window would go, as the GNOME side found it */
export interface Target {
    /** The window that it would go beside or into the stack of */
    frame: Rect;
    /** Whether that window is the dragged one's sibling in its fork */
    sibling: boolean;
    /** The area of the dragged window's fork */
    fork_area: Rect;
    /** Whether the dragged window is in a stack */
    in_stack: boolean;
}

export class Grab<Id = number> {
    /** The window being grabbed, and its frame when the grab started */
    private session: { window: Id; rect: Rect } | null = null;

    /**
     * @param same Whether two ids are the same window
     */
    constructor(private readonly same: (a: Id, b: Id) => boolean = (a, b) => a === b) {}

    /** The window being grabbed, if one is */
    get window(): Id | null {
        return this.session?.window ?? null;
    }

    /** Whether `window` is the one being grabbed */
    holds(window: Id): boolean {
        return this.session !== null && this.same(this.session.window, window);
    }

    /**
     * Starts grabbing a tilable window, which ends any other grab.
     *
     * @returns Whether to preview where the window would go, which only a move with the mouse does
     */
    start(window: WindowHandle<Id>, kind: GrabKind, in_overview: boolean): boolean {
        const { x, y, width, height } = window.rect();
        this.session = { window: window.entity, rect: { x, y, width, height } };

        return kind === GrabKind.Move && !in_overview;
    }

    /** Forgets the grab, if there is one */
    cancel() {
        this.session = null;
    }

    /** What dropping the grabbed tilable `window` as `drop` describes means for it */
    end(window: WindowHandle<Id>, drop: Drop): GrabOutcome {
        if (drop.minimized) return { kind: 'minimized' };
        if (drop.maximized) return { kind: 'none' };

        if (drop.kind === GrabKind.Overview && drop.tiling) {
            return drop.pointer_in_work_area ? { kind: 'reflow' } : { kind: 'drop', other_monitor: true };
        }

        const session = this.session;
        if (session === null || !this.same(session.window, window.entity)) return { kind: 'not_grabbed' };

        if (!drop.tiling) return drop.snap_to_grid ? { kind: 'snap' } : { kind: 'none' };

        const rect = window.rect();
        const start = session.rect;

        if (drop.kind === GrabKind.Move || drop.kind === GrabKind.KeyboardMove) {
            if (start.x === rect.x && start.y === rect.y) return { kind: 'none' };

            // Dropped within where it was, a window that isn't in a tree is reflowed instead
            if (contains(start, drop.pointer) && !drop.tiled) return { kind: 'reflow' };

            return { kind: 'drop', other_monitor: drop.other_monitor };
        }

        if (!drop.tiled) return { kind: 'none' };

        // A click on a resize edge can begin and end a grab without changing the window
        const movement = calculate(start, rect);
        if (movement === Movement.NONE) return { kind: 'none' };

        return { kind: 'resize', movement };
    }

    /**
     * Where the overlay previews that the dragged window would go: all of an empty workspace, or the
     * part of its target nearest the pointer. Next to a sibling that it isn't stacked with, it would
     * take the side of their fork.
     *
     * @param empty_area The work area that the window would fill, if the workspace has no tiled window
     */
    overlay_for(
        pointer: [x: number, y: number],
        empty_area: Rect | null,
        target: Target | null,
        stacking_with_mouse: boolean,
    ): Rect | null {
        if (empty_area !== null) return overlay_area(empty_area, Side.CENTER);
        if (target === null) return null;

        const area = target.sibling && !target.in_stack ? target.fork_area : target.frame;
        return overlay_area(area, nearest_side(pointer, area, stacking_with_mouse).side);
    }
}

function contains(rect: Rect, [x, y]: [number, number]): boolean {
    return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}
