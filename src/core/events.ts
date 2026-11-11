/**
 * Listeners to events of several kinds, given as the kind's name and its arguments.
 *
 * A listener may return true to take over what happens next, which `emit` says to the emitter, such as
 * when auto-tiling focuses a new window itself once it has tiled it.
 */
export class Events<E extends Record<string, Array<unknown>>> {
    private readonly listeners: { [K in keyof E]?: Array<(...args: E[K]) => boolean | void> } = {};

    /** Listens to events of a kind, after the listeners that are there already */
    on<K extends keyof E>(kind: K, listener: (...args: E[K]) => boolean | void) {
        (this.listeners[kind] ??= []).push(listener);
    }

    /** Tells every listener to the kind, in the order they started listening, and says whether one took over */
    emit<K extends keyof E>(kind: K, ...args: E[K]): boolean {
        let taken = false;
        for (const listener of this.listeners[kind] ?? []) {
            if (listener(...args) === true) taken = true;
        }

        return taken;
    }
}
