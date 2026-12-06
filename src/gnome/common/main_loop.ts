import GLib from 'gi://GLib';

export class MainLoop {
    private readonly queue: Array<() => void> = [];

    private source: SignalID = 0;

    readonly timeouts = new Set<number>();

    stop() {
        for (const tag of this.timeouts) GLib.source_remove(tag);
        this.timeouts.clear();

        if (this.source) GLib.source_remove(this.source);
        this.source = 0;
        this.queue.length = 0;
    }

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
