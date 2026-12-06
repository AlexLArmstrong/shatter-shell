interface Disconnectable {
    disconnect(id: number): void;
}

export class Signals<Source extends Disconnectable> {
    private readonly connections = new Map<Source, Array<number>>();

    connect<T extends Source>(source: T, connect: (source: T) => number): number {
        const id = connect(source);

        const ids = this.connections.get(source);
        if (ids) {
            ids.push(id);
        } else {
            this.connections.set(source, [id]);
        }

        return id;
    }

    disconnect_all() {
        for (const [source, ids] of this.connections) {
            for (const id of ids) source.disconnect(id);
        }

        this.connections.clear();
    }
}
