import type Mtk from 'gi://Mtk';

import type { Fork } from './fork.js';
import type { ShatterWindow } from './shatter_window.js';

import { Tree, type WorkspaceList } from './tree.js';

export class Trees implements Iterable<Tree> {
    private readonly trees = new Set<Tree>();

    constructor(
        private readonly workspaces: WorkspaceList,
        private readonly make_root: (window: ShatterWindow, area: Mtk.Rectangle, tree: Tree) => Fork,
    ) {}

    [Symbol.iterator](): Iterator<Tree> {
        return this.trees.values();
    }

    add_tree(window: ShatterWindow, area: Mtk.Rectangle, id: MonitorWorkspaceID, on_primary: boolean): Tree {
        const workspace = this.workspaces.at(id[1]) ?? this.workspaces.active();
        const tree = new Tree(id[0], workspace, on_primary, this.workspaces, tree =>
            this.make_root(window, area, tree),
        );
        this.trees.add(tree);

        return tree;
    }

    remove(tree: Tree) {
        this.trees.delete(tree);
    }

    find_tree([src_mon, src_work]: MonitorWorkspaceID): Tree | null {
        for (const tree of this.trees) {
            if (tree.monitor == src_mon && tree.is_on(src_work)) return tree;
        }

        return null;
    }

    /** Moves every tree `change` pixels in from each edge, except smart-gapped ones */
    move_in(change: number) {
        for (const { root: fork } of this.trees) {
            if (fork.smart_gapped) continue;

            fork.area.x += change;
            fork.area.y += change;
            fork.area.width -= change * 2;
            fork.area.height -= change * 2;
        }
    }

    /** The trees that hold a single window, with their monitors */
    *lone_trees(): Generator<[Fork, MonitorID], void> {
        for (const { root: fork } of this.trees) {
            if (fork.right === null) yield [fork, fork.monitor];
        }
    }
}
