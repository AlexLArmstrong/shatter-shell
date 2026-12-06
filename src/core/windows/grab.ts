import Mtk from 'gi://Mtk';
/**
 * The user grabbing a window with the mouse or keyboard, to move or resize it: what the drop means,
 * and where the overlay previews it. The GNOME side connects the grab signals, finds what's under the
 * pointer, and carries out the outcome.
 */

import type { ShatterWindow } from './shatter_window.js';

import { nearest_side, overlay_area, Side } from '../geometry/geom.js';
import { calculate, Movement } from '../geometry/movement.js';

/** How a window is grabbed */
export enum GrabKind {
    Move,
    KeyboardMove,
    /** Resized, with the mouse or the keyboard */
    Resize,
    Overview,
}

/** What dropping a grabbed window means for it */
export type GrabOutcome =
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
    | { kind: 'snap' };

/** Where the window was dropped, and what's around it, as the GNOME side sees it */
export interface Drop {
    kind: GrabKind;
    minimized: boolean;
    maximized: boolean;
    /** Whether the auto-tiler is on */
    tiling: boolean;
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
    frame: Mtk.Rectangle;
    /** Whether that window is the dragged one's sibling in its fork */
    sibling: boolean;
    /** The area of the dragged window's fork */
    fork_area: Mtk.Rectangle;
    /** Whether the dragged window is in a stack */
    in_stack: boolean;
}

export class Grab {
    /** The window being grabbed, and its frame when the grab started */
    private session: { window: number; rect: Mtk.Rectangle } | null = null;

    get window(): number | null {
        return this.session?.window ?? null;
    }

    /**
     * Starts grabbing a tilable window, which ends any other grab.
     *
     * @returns Whether to preview where the window would go, which only a move with the mouse does
     */
    start(window: ShatterWindow, kind: GrabKind, in_overview: boolean): boolean {
        const { x, y, width, height } = window.frame();
        this.session = { window: window.id, rect: new Mtk.Rectangle({ x, y, width, height }) };

        return kind === GrabKind.Move && !in_overview;
    }

    cancel() {
        this.session = null;
    }

    /** What dropping the grabbed tilable `window` as `drop` describes means for it */
    end(window: ShatterWindow, drop: Drop): GrabOutcome {
        if (drop.minimized) return { kind: 'minimized' };
        if (drop.maximized) return { kind: 'none' };

        if (drop.kind === GrabKind.Overview && drop.tiling) {
            return drop.pointer_in_work_area ? { kind: 'reflow' } : { kind: 'drop', other_monitor: true };
        }

        const session = this.session;
        if (session === null || session.window !== window.id) return { kind: 'not_grabbed' };

        if (!drop.tiling) return drop.snap_to_grid ? { kind: 'snap' } : { kind: 'none' };

        const rect = window.frame();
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
        empty_area: Mtk.Rectangle | null,
        target: Target | null,
        stacking_with_mouse: boolean,
    ): Mtk.Rectangle | null {
        if (empty_area !== null) return overlay_area(empty_area, Side.CENTER);
        if (target === null) return null;

        const area = target.sibling && !target.in_stack ? target.fork_area : target.frame;
        return overlay_area(area, nearest_side(pointer, area, stacking_with_mouse).side);
    }
}

function contains(rect: Mtk.Rectangle, [x, y]: [number, number]): boolean {
    return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}
