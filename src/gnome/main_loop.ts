import GLib from 'gi://GLib';

import { GLibExecutor } from '../executor.js';

/**
 * Runs callbacks from GLib's main loop once it's idle, one at a time and in the order they came, so
 * that the signals of one change have all arrived by then
 */
export class MainLoop {
    private readonly executor = new GLibExecutor<() => void>();

    /** GLib sources that are removed when the extension is disabled */
    readonly timeouts = new Set<number>();

    /** Removes the GLib sources in {@link timeouts} */
    stop() {
        for (const tag of this.timeouts) GLib.source_remove(tag);
        this.timeouts.clear();
    }

    /** Runs `callback` once the main loop is idle, after what was asked for before it */
    later(callback: () => void) {
        this.executor.wake(callback => callback(), callback);
    }
}
