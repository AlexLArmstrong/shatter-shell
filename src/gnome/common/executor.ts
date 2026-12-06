import GLib from 'gi://GLib';

import type { Migration } from '../../core/desktop/monitor_changes.js';

export class OnceExecutor {
    #iterable: Iterable<Migration>;
    #source: SignalID | null = null;

    constructor(iterable: Iterable<Migration>) {
        this.#iterable = iterable;
    }

    start(delay: number, apply: (v: Migration) => boolean, then?: () => void) {
        this.stop();

        const iterator = this.#iterable[Symbol.iterator]();

        this.#source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            const next = iterator.next().value ?? undefined;
            if (typeof next === 'undefined') {
                if (then) then();
                return GLib.SOURCE_REMOVE;
            } else {
                return apply(next);
            }
        });
    }

    stop() {
        if (this.#source !== null) {
            GLib.source_remove(this.#source);
            this.#source = null;
        }
    }
}

export class ChannelExecutor {
    #channel: Array<() => void> = [];

    #source: number | null = null;

    clear() {
        this.#channel.splice(0);
    }

    get length(): number {
        return this.#channel.length;
    }

    send(v: () => void) {
        this.#channel.push(v);
    }

    start(delay: number, apply: (v: () => void) => boolean) {
        this.stop();

        this.#source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            const next = this.#channel.shift();
            if (typeof next === 'undefined') {
                return GLib.SOURCE_CONTINUE;
            } else {
                return apply(next);
            }
        });
    }

    stop() {
        if (this.#source !== null) {
            GLib.source_remove(this.#source);
            this.#source = null;
        }
    }
}
