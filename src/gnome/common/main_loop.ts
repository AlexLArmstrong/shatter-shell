import GLib from 'gi://GLib';

/**
 * Runs callbacks from GLib's main loop once it's idle, one at a time and in the order they came, so
 * that the signals of one change have all arrived by then
 */
export class MainLoop {
    /** The callbacks still to run, the next one last */
    private readonly queue: Array<() => void> = [];

    /** The idle source that runs them, while there are any */
    private source: SignalID = 0;

    /** GLib sources that are removed when the extension is disabled */
    readonly timeouts = new Set<number>();

    /** Removes the GLib sources in {@link timeouts}, and drops the callbacks that haven't run yet */
    stop() {
        for (const tag of this.timeouts) GLib.source_remove(tag);
        this.timeouts.clear();

        if (this.source) GLib.source_remove(this.source);
        this.source = 0;
        this.queue.length = 0;
    }

    /**
     * Runs `callback` once the main loop is idle, after what was asked for before it. One callback runs
     * each time the loop is idle, and the idle source only exists while there are callbacks to run.
     */
    later(callback: () => void) {
        this.queue.unshift(callback);
        if (this.source) return;

        this.source = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this.queue.pop()?.();

            if (this.queue.length === 0) {
                this.source = 0;
                return false;
            }

            return true;
        });
    }
}
