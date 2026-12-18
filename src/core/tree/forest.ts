import Mtk from 'gi://Mtk';

import type { LayoutSizes } from '../layout_sizes.js';
import type { Logger } from '../logger.js';
import type { EdgeSide } from '../movement.js';
import type { ShatterWindow } from '../shatter_window.js';
import type { Branch } from './node.js';
import type { TabBar } from './tab_bar.js';
import type { WorkspaceList } from './workspace_list.js';

import * as arena from '../arena.js';
import { Fork } from './fork.js';
import { Leaf } from './leaf.js';
import { Orientation } from './orientation.js';
import { place, place_by_keyboard } from './placement.js';
import { Tree, type TreeJson } from './tree.js';

const { Arena } = arena;
interface MoveBySide {
    side: EdgeSide;
}

interface MoveByKeyboard {
    src: Mtk.Rectangle;
}

interface MoveByAuto {
    auto: 0;
}

export type MoveBy = MoveBySide | MoveByKeyboard | MoveByAuto;

export type ForestJson = {
    trees: TreeJson[];
};

/** A collection of forks separated into trees
 *
 * Each display on each workspace has their own unique tree. A tree is a
 * collection of starting from an uppermost fork, and branching into
 * deeply-nested sub-forks.
 *
 * Each fork represents two nodes and an orientation, whereby a node may either
 * be a window or another fork. As windows are attached to other windows,
 * forks will be dynamically removed and created to accomodate the new
 * arrangement.
 */
export class Forest<B extends TabBar = TabBar> {
    constructor(
        private readonly workspaces: WorkspaceList,
        private readonly sizes: LayoutSizes,
        private readonly log: Logger,
    ) {}

    private readonly _trees = new Set<Tree>();

    stacks: arena.Arena<B> = new Arena();

    toJson(): ForestJson {
        return {
            trees: [...this.trees].map(tree => tree.toJson()),
        };
    }

    /**
     * Revives saved trees into this new forest, with a tab bar from `make_tab_bar`
     * for each stack. Fills `revived` with each revived fork by the id it was saved with.
     */
    revive(
        json: ForestJson,
        make_tab_bar: (leaf: Leaf) => B,
        window_of: (id: WindowID) => ShatterWindow | null,
        on_primary: (monitor: MonitorID) => boolean,
        revived: Map<number, Fork>,
    ) {
        for (const saved of json.trees) {
            const tree = Tree.fromJson(saved, this.workspaces, on_primary(saved.monitor), window_of, revived);
            if (tree) this._trees.add(tree);
        }

        // Each stack keeps its slot, which minimized windows remember it by
        const slots: Array<B | null> = [];
        for (const { root } of this.trees) {
            for (const leaf of this.iter(root)) {
                if (!leaf.is_leaf() || leaf.tab_bar_idx === null) continue;

                const idx = leaf.tab_bar_idx;
                leaf.create_tab_bar(leaf => (slots[idx] = make_tab_bar(leaf)));
                leaf.tab_bar?.redraw();
            }
        }
        this.stacks = Arena.fromJson(slots);
    }

    tab_bar_of(leaf: Leaf): B | null {
        return leaf.tab_bar_idx === null ? null : this.stacks.get(leaf.tab_bar_idx);
    }

    attach_fork(fork: Fork, window: ShatterWindow, is_left: boolean) {
        const node = new Leaf(window);

        if (is_left) {
            if (fork.right) {
                fork.right = this.create_fork(fork.left, fork.right, fork.area_of_right(this.sizes), fork.tree);
            } else {
                fork.right = fork.left;
            }

            fork.left = node;
        } else {
            if (fork.right) {
                fork.left = this.create_fork(fork.left, fork.right, fork.area_of_left(this.sizes), fork.tree);
            }

            fork.right = node;
        }
    }

    attach_stack(stack: Leaf, fork: Fork, window: ShatterWindow, stack_from_left: boolean): Fork | null {
        if (!stack.tab_bar) {
            this.log.warn('attempted to attach to stack that does not exist');
            return null;
        }

        stack.insert(window, stack_from_left);
        if (window.has_focus()) stack.activate(window);

        return fork;
    }

    /** Attaches a `new` window to the fork which `onto` is attached to. */
    attach_window(
        onto: ShatterWindow,
        new_window: ShatterWindow,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Fork | null {
        const leaf = onto.leaf;
        const fork = leaf?.parent;
        if (!leaf || !fork) return null;

        if (leaf.tabbed) return this.attach_stack(leaf, fork, new_window, stack_from_left);

        const on_left = fork.left === leaf;
        const side = on_left ? fork.left : fork.right;
        if (!side) return null;

        const new_node = new Leaf(new_window);
        if (on_left && !fork.right) {
            fork.right = new_node;
            fork.set_ratio(fork.length() / 2);
            if ('src' in place_by) place_by_keyboard(fork, place_by.src);
        } else {
            const area = on_left ? fork.area_of_left(this.sizes) : fork.area_of_right(this.sizes);
            const split = this.create_fork(side, new_node, area, fork.tree);
            if (on_left) {
                fork.left = split;
            } else {
                fork.right = split;
            }
            place(split, place_by, new_node);
        }

        return fork;
    }

    create_fork(left: Branch, right: Branch | null, area: Mtk.Rectangle, tree: Tree): Fork {
        const orientation = area.width > area.height ? Orientation.HORIZONTAL : Orientation.VERTICAL;
        return new Fork(left, right, area, tree, orientation);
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

    add_tree(window: ShatterWindow, area: Mtk.Rectangle, id: MonitorWorkspaceID, on_primary: boolean): Tree {
        const workspace = this.workspaces.at(id[1]) ?? this.workspaces.active();
        const tree = new Tree(id[0], workspace, on_primary, this.workspaces);
        tree.root = this.create_fork(new Leaf(window), null, area, tree);
        this._trees.add(tree);

        return tree;
    }

    delete_fork(fork: Fork) {
        if (fork.is_root) this._trees.delete(fork.tree);
        fork.destroy();
    }

    /** Detaches a window from its fork, re-arranging the fork's tree as necessary */
    detach(window: ShatterWindow): Fork | null {
        const fork = window.leaf?.parent;
        if (!fork) return null;

        // The fork which has been modified, and requires rebalancing
        let reflow_fork: Fork | null = null,
            // Stack detachments, however, need not rebalance the fork
            stack_detach = false;

        const parent = fork.parent;
        const on_left = fork.left.has(window);
        const branch = on_left ? fork.left : fork.right?.has(window) ? fork.right : null;

        if (branch?.is_leaf() && branch.windows.length > 1) {
            reflow_fork = fork;
            stack_detach = true;
            branch.remove(window);
        } else if (branch?.is_leaf()) {
            if (branch.tab_bar_idx !== null) this.stacks.remove(branch.tab_bar_idx);
            branch.destroy_tab_bar();

            if (on_left) {
                if (parent && fork.right) {
                    reflow_fork = this.reassign_child_to_parent(fork, parent, fork.right);
                } else if (fork.right) {
                    reflow_fork = fork;
                    if (fork.right.is_leaf()) {
                        fork.left = fork.right;
                        fork.right = null;
                    } else {
                        this.reassign_children_to_parent(fork, fork.right);
                    }
                } else {
                    this.delete_fork(fork);
                }
            } else if (parent) {
                reflow_fork = this.reassign_child_to_parent(fork, parent, fork.left);
            } else {
                reflow_fork = fork;

                if (fork.left.is_leaf()) {
                    fork.right = null;
                } else {
                    this.reassign_children_to_parent(fork, fork.left);
                }
            }
        }

        if (reflow_fork && !stack_detach) {
            reflow_fork.rebalance_orientation();
        }

        return reflow_fork;
    }

    get trees(): ReadonlySet<Tree> {
        return this._trees;
    }

    forks(): Fork[] {
        const forks: Fork[] = [];
        for (const { root } of this._trees) {
            forks.push(root);
            for (const node of this.iter(root)) {
                if (!node.is_leaf()) forks.push(node);
            }
        }
        return forks;
    }

    find_tree([src_mon, src_work]: MonitorWorkspaceID): Tree | null {
        for (const tree of this.trees) {
            if (tree.monitor == src_mon && tree.is_on(src_work)) return tree;
        }

        return null;
    }

    *iter(start: Fork) {
        let fork: Fork | undefined = start;
        const forks = Array.from<Fork>({ length: 2 });

        while (fork) {
            {
                if (!fork.left.is_leaf()) forks.push(fork.left);
                yield fork.left;
            }

            if (fork.right) {
                if (!fork.right.is_leaf()) forks.push(fork.right);
                yield fork.right;
            }

            fork = forks.pop()!;
        }
    }

    /**
     * Reassigns the child of a fork to the parent
     */
    private reassign_child_to_parent(child: Fork, parent: Fork, branch: Branch): Fork {
        if (parent.left === child) {
            parent.left = branch;
        } else {
            parent.right = branch;
        }

        this.delete_fork(child);

        return parent;
    }

    reassign_to_parent(child: Fork, reassign: Branch) {
        const p_fork = child.parent;
        if (p_fork) {
            if (p_fork.left === child) {
                p_fork.left = reassign;
            } else {
                p_fork.right = reassign;
            }

            this.delete_fork(child);
        }
    }

    private reassign_children_to_parent(parent: Fork, child: Fork) {
        parent.left = child.left;
        parent.right = child.right;

        this.delete_fork(child);
    }
}
