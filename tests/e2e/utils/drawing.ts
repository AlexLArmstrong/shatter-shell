import type GdkPixbuf from 'gi://GdkPixbuf';

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { TestWindow } from './window.js';

export type Color = readonly [red: number, green: number, blue: number];

/** Looks at one of this many pixels in both directions. */
const STEP = 8;
/** How far a channel may be off. */
const TOLERANCE = 18;
/** How much of a window has to be drawn. The rest is for its name, borders and rounded corners. */
const MIN_DRAWN = 0.8;
/** Fewer pixels than this in the color of a window can be a coincidence, such as in an icon. */
const MIN_PIXELS = 25;

/** They're as different as possible, also from the background and from GNOME's blue buttons. */
const COLORS: Color[] = [
    [251, 128, 131],
    [18, 240, 222],
    [178, 150, 255],
    [254, 200, 75],
    [149, 187, 70],
    [57, 181, 255],
    [249, 182, 252],
    [194, 99, 0],
    [0, 151, 117],
    [92, 70, 167],
    [118, 238, 165],
    [158, 43, 54],
    [213, 215, 137],
    [230, 152, 37],
    [136, 106, 207],
    [56, 199, 137],
    [202, 84, 90],
    [86, 147, 43],
    [4, 134, 211],
    [176, 91, 170],
    [48, 108, 0],
    [218, 135, 222],
    [18, 107, 71],
    [135, 52, 130],
];

export function pick_color(used: (Color | null)[]): Color {
    return COLORS.find(color => !used.includes(color)) ?? COLORS[used.length % COLORS.length]!;
}

/** Takes a screenshot of all monitors, with one pixel for `STEP` in both directions. A large one would take seconds. */
function take_small_screenshot(): Promise<GdkPixbuf.Pixbuf> {
    const { stage } = global;
    const { width, height } = stage;
    const rect = new Mtk.Rectangle({ x: 0, y: 0, width, height });
    const content = stage.paint_to_content(rect, 1 / STEP, null, Clutter.PaintFlag.NO_CURSORS);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const texture = (content as Clutter.TextureContent).get_texture();

    const stream = Gio.MemoryOutputStream.new_resizable();
    return new Promise((resolve, reject) => {
        Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, 1, null, 0, 0, 1, stream, (_, result) => {
            try {
                resolve(Shell.Screenshot.composite_to_stream_finish(result)!);
            } catch (error) {
                reject(error);
            }
        });
    });
}

/**
 * Compares what is on the screen with the windows that should be.
 *
 * It only looks for the colors of the test's own windows, so it doesn't depend on the style of the shell or the
 * extension. This finds windows that are drawn on the wrong workspace, are transparent, or are covered by something.
 */
export async function drawing_problems(windows: TestWindow[]): Promise<string[]> {
    if (Main.overview.visible || Main.modalCount > 0 || Main.sessionMode.currentMode !== 'user') return [];

    const screenshot = await take_small_screenshot();
    const pixels = screenshot.get_pixels();
    const color_at = (x: number, y: number): Color => {
        if (x < 0 || y < 0) return [0, 0, 0];
        const i = Math.floor(y / STEP) * screenshot.rowstride + Math.floor(x / STEP) * screenshot.n_channels;
        return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    };

    // Topmost first
    const on_screen = global
        .get_window_actors()
        .toReversed()
        .filter(actor => actor.visible && actor.opacity > 0)
        .map(({ meta_window }) => {
            const test_window = windows.find(({ meta }) => meta === meta_window);
            // Reading a property of a GNOME object thousands of times is slow
            const { x, y, width, height } = meta_window!.get_frame_rect();
            return { test_window, left: x, top: y, right: x + width, bottom: y + height };
        });

    const samples = new Map(windows.map(window => [window, { total: 0, expected: 0, drawn: 0, stray: 0 }]));
    for (const { x: left, y: top, width, height } of Main.layoutManager.monitors) {
        for (let y = top + STEP / 2; y < top + height; y += STEP) {
            for (let x = left + STEP / 2; x < left + width; x += STEP) {
                const here = on_screen.filter(
                    window => x >= window.left && x < window.right && y >= window.top && y < window.bottom,
                );
                for (const { test_window } of here) if (test_window) samples.get(test_window)!.total += 1;
                const top_window = here[0]?.test_window;
                const color = color_at(x, y);
                if (top_window?.color) samples.get(top_window)!.expected += 1;
                if (top_window && is_similar(top_window.color, color)) {
                    samples.get(top_window)!.drawn += 1;
                    continue;
                }
                // Where two windows meet, the screenshot has a line in a mix of their colors
                const nearby = [color, color_at(x - STEP, y), color_at(x, y - STEP), color_at(x - STEP, y - STEP)];
                const stray = windows.find(window => nearby.every(other => is_similar(window.color, other)));
                if (stray) samples.get(stray)!.stray += 1;
            }
        }
    }

    return [...samples].flatMap(([window, { total, expected, drawn, stray }]) => {
        const problems: string[] = [];
        // The shadow of a window above it can darken all of what is left of a small window
        const is_covered = expected < total / 2;
        if (!is_covered && expected >= MIN_PIXELS && drawn < expected * MIN_DRAWN) {
            const share = Math.round((100 * drawn) / expected);
            problems.push(`Is only drawn on ${share}% of its frame: ${window.summary}`);
        }
        if (stray >= MIN_PIXELS) problems.push(`Is drawn where it isn't: ${window.summary}`);
        return problems;
    });
}

function is_similar(a: Color | null, b: Color): boolean {
    return !!a && a.every((channel, i) => Math.abs(channel - b[i]!) <= TOLERANCE);
}
