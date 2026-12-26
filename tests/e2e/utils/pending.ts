// oxlint-disable no-await-in-loop

import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

const EXTENSION_PATH = 'extensions/shatter-shell@';
/** Milliseconds that have to pass without a change, for events that are still on their way. */
const QUIET_TIME = 150;
const INTERVAL = 25;
/** A timer that repeats more slowly than this can do something else each time, such as moving the next windows. */
const FAST = 450;
/** Functions whose timers don't change any window, only its border at most. If one gets another name, tests are only slower. */
const HARMLESS = ['maybe_animate_next_movement', 'show_border'];

interface Source {
    /** Where the extension added it, as in `restack extension.js:900`. */
    origin: string;
    interval: number;
    /** When it ran for the last two times. */
    runs: [number, number];
}

const sources = new Map<number, Source>();
let last_finished = 0;

/** Keeps track of the timers and idle callbacks that the extension adds from now on. */
export function watch_sources() {
    const { timeout_add, idle_add, source_remove } = GLib;

    const watch = (add: (callback: () => boolean) => number, interval: number, callback: () => boolean): number => {
        const line = new Error().stack?.split('\n').find(frame => frame.includes(EXTENSION_PATH));
        if (!line || HARMLESS.some(name => line.startsWith(name))) return add(callback);

        const source: Source = { origin: line.replace(/@.*\/([^/]+:\d+):\d+$/, ' $1'), interval, runs: [0, 0] };
        const id = add(() => {
            let repeats = false;
            try {
                repeats = callback();
            } finally {
                source.runs = [source.runs[1], GLib.get_monotonic_time()];
                if (!repeats) {
                    sources.delete(id);
                    last_finished = source.runs[1];
                }
            }
            return repeats;
        });
        sources.set(id, source);
        return id;
    };

    Object.assign(GLib, {
        timeout_add: (priority: number, interval: number, callback: () => boolean) =>
            watch(watched => timeout_add(priority, interval, watched), interval, callback),
        idle_add: (priority: number, callback: () => boolean) =>
            watch(watched => idle_add(priority, watched), 0, callback),
        source_remove: (id: number) => {
            sources.delete(id);
            return source_remove(id);
        },
    });
}

const ANIMATED = ['opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y', 'x', 'y'];

function find_animations(): string[] {
    const animations = global
        .get_window_actors()
        .filter(actor => ANIMATED.some(property => actor.get_transition(property)))
        .map(actor => `animation of ${actor.meta_window?.title}`);
    if (Main.overview.animationInProgress) animations.push('animation of the overview');
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { _workspaceAnimation } = Main.wm as unknown as { _workspaceAnimation?: { _switchData?: unknown } };
    if (_workspaceAnimation?._switchData) animations.push('animation of a workspace switch');
    return animations;
}

/**
 * Finds the timers and idle callbacks that may still change something.
 *
 * One that repeats won't, if it has run since the last change without changing anything, or twice if it's slow.
 */
function find_pending_sources(last_change: number): string[] {
    return [...sources.values()]
        .filter(({ interval, runs }) => (interval > FAST ? runs[0] : runs[1]) <= last_change)
        .map(({ origin }) => origin);
}

/**
 * Waits until nothing is going to change any more.
 *
 * That's when no timer, idle callback or animation is pending, the app has handled all events, and `state` has stayed
 * the same for a moment.
 */
export async function wait_until_idle(state: () => string, sync: () => Promise<void>, timeout = 20_000) {
    const start = GLib.get_monotonic_time();
    let last_state = state();
    let last_change = start;
    let has_synced = false;
    for (;;) {
        const animations = find_animations();
        const current = state();
        const now = GLib.get_monotonic_time();
        if (current !== last_state || animations.length > 0) {
            last_state = current;
            last_change = now;
            has_synced = false;
        }
        const pending = [...animations, ...find_pending_sources(last_change)];
        const quiet = now - Math.max(last_change, last_finished) >= QUIET_TIME * 1000;
        if (pending.length === 0 && quiet) {
            if (has_synced) return;
            await sync();
            has_synced = true;
        }
        if (now - start > timeout * 1000)
            throw new Error(`Still changing after ${timeout} ms: ${[...pending, current].join('\n')}`);
        await Scripting.sleep(INTERVAL);
    }
}
