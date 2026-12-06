export class Events<E extends Record<string, Array<unknown>>> {
    private readonly listeners: { [K in keyof E]?: Array<(...args: E[K]) => boolean | void> } = {};

    on<K extends keyof E>(kind: K, listener: (...args: E[K]) => boolean | void) {
        (this.listeners[kind] ??= []).push(listener);
    }

    emit<K extends keyof E>(kind: K, ...args: E[K]): boolean {
        let taken = false;
        for (const listener of this.listeners[kind] ?? []) {
            if (listener(...args) === true) taken = true;
        }

        return taken;
    }
}
