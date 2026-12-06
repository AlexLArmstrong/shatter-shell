import Mtk from 'gi://Mtk';

import type { NodeLeaf } from '../tree/node.js';

/**
 * A window as the display server has it: what services in src/core can ask about a window, and ask
 * of it, without depending on GNOME. The extension implements it with `MutterWindow`, and tests with
 * fakes.
 *
 * Monitors and workspaces are plain indices here, so that tests can use numbers.
 */
export interface ShatterWindow {
    /** The window's id, which is never reused */
    readonly id: number;

    leaf: NodeLeaf | null;

    /** The window's frame */
    frame(): Mtk.Rectangle;

    /** The index of the monitor that the window is on */
    monitor_id(): number;

    /** The index of the workspace that the window is on */
    workspace_id(): number;

    /** The name of the window's app */
    name(): string;

    title(): string;

    wm_class(): string | null;

    /** The window's role, such as 'quake' for a drop-down terminal */
    role(): string | null;

    /** The smallest and largest size that the window allows, where it says */
    size_limits(): SizeLimits;

    /** Whether the window is a normal window, rather than a dialog, menu or the like */
    is_normal(): boolean;

    skips_taskbar(): boolean;

    /** Whether the window belongs to another one, as dialogs do */
    is_transient(): boolean;

    is_maximized(): boolean;

    is_minimized(): boolean;
}

/** A window's smallest and largest [width, height], each only if the window says */
export interface SizeLimits {
    min: [number, number] | null;
    max: [number, number] | null;
}
