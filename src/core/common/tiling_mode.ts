/**
 * The keyboard's tiling mode: the window it tiles while it's on, and whether it's resizing that window
 * right now, which keeps the trees' ratios as the window is laid out
 */
export class TilingMode {
    /** The window being tiled by keyboard, while the mode is on */
    window: WindowId | null = null;

    /** Whether the window is being resized by keyboard right now */
    resizing: boolean = false;
}
