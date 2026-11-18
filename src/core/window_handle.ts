import type { Rect } from './geom.js';

/**
 * A window as the display server has it: what services in src/core can ask about a window, and ask
 * of it, without depending on GNOME. The extension implements it with `MutterWindow`, and tests with
 * fakes.
 *
 * Monitors and workspaces are plain indices here, so that tests can use numbers. The id's type is a
 * parameter, so that tests can use numbers too.
 */
export interface WindowHandle<Id = number> {
    /** The window's id */
    readonly entity: Id;

    /** The window's frame */
    rect(): Rect;

    /** The index of the monitor that the window is on */
    monitor_id(): number;

    /** The index of the workspace that the window is on */
    workspace_id(): number;

    /** The tab bar of the stack that the window is in, if it has one */
    readonly stack: number | null;
}
