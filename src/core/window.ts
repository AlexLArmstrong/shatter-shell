import type { Rect } from './geom.js';
import type { WindowHandle } from './window_handle.js';

/**
 * A window that the extension manages: its state as the extension sees it, and the handle to the
 * window as the display server has it.
 *
 * @typeParam H The handle, which the extension's GNOME code reaches through to the GNOME window
 */
export class Window<H extends WindowHandle = WindowHandle> {
    /** Set when the user made this window float, though it would be tiled */
    floating: boolean = false;

    /** Set when the user made this window tile, though it would float */
    force_tile: boolean = false;

    /** Set while changes to this window's size are ignored, such as while it's being moved */
    blocked: boolean = false;

    /** Where the window was before it was first tiled, to put it back there when it's untiled */
    prev_rect: Rect | null = null;

    /** Set while the window only moves within the tree, so that detaching it doesn't put it back */
    ignore_detach: boolean = false;

    /** Set while the window's tree is waiting to be given a workspace, after the monitors changed */
    reassignment: boolean = false;

    constructor(readonly handle: H) {}

    /** The window's id */
    get entity(): number {
        return this.handle.entity;
    }
}
