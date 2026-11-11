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

    constructor(readonly handle: H) {}

    /** The window's id */
    get entity(): number {
        return this.handle.entity;
    }

    /**
     * Floats a window that may be tiled, or forces one that may not to tile, as the user toggles it,
     * and says whether to untile or to tile it now
     */
    toggle_floating(was_tilable: boolean): 'untile' | 'tile' {
        if (was_tilable) {
            this.force_tile = false;
            this.floating = true;
            return 'untile';
        }

        this.floating = false;
        this.force_tile = true;
        return 'tile';
    }

    /**
     * The class that a floating exception names the window's app by: its class, or its name if the
     * class is empty, or null if it has neither
     */
    app_class(): string | null {
        const wm_class = this.handle.wm_class();
        if (wm_class === null) return null;

        const app = wm_class.length ? wm_class : this.handle.name();
        return app.length ? app : null;
    }

    /**
     * Whether the window may be tiled, as far as what it is goes. Being minimized, maximized or
     * fullscreen for now doesn't count.
     *
     * The user's choice wins. Otherwise only normal windows that can be resized to a size that leaves
     * room for others, that aren't transient or a drop-down terminal, that have a class, and that the
     * floating exceptions don't mention, are tiled.
     */
    is_tilable(rules: TilingRules): boolean {
        if (this.force_tile) return true;
        if (this.floating) return false;

        const handle = this.handle;

        // Quake-style terminals such as Tilix's quake mode
        if (handle.role() === 'quake') return false;

        const { min, max } = handle.size_limits();

        if (min && max) {
            const allows_resize = max[0] > min[0] && max[1] > min[1];
            if (!allows_resize) return false;
        }

        // Some windows have a very big minimum size, leaving insufficient space for neighbouring
        // windows, such as Steam and Winboat at certain scalings
        if (min) {
            const [width, height] = rules.oversized();
            if ((width > 0 && min[0] > width) || (height > 0 && min[1] > height)) return false;
        }

        let wm_class = handle.wm_class();
        if (wm_class !== null && !wm_class.trim().length) {
            wm_class = handle.name();
        }

        return (
            handle.is_normal()
            && !handle.skips_taskbar()
            // Transient windows are most likely dialogs
            && !handle.is_transient()
            // If a window lacks a class, it's probably a web browser dialog
            && wm_class !== null
            && !rules.shall_float(wm_class, handle.title())
        );
    }
}

/** The settings that decide which windows may be tiled */
export interface TilingRules {
    /** The minimum [width, height] above which a window is too big to tile, where 0 means no limit */
    oversized(): [number, number];

    /** Whether the floating exceptions say that windows of this class and title float */
    shall_float(wm_class: string, title: string): boolean;
}
