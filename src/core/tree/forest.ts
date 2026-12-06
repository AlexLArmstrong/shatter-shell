import Mtk from 'gi://Mtk';

import type { LayoutSizes } from '../geometry/layout_sizes.js';
import type { ShatterWindow } from '../windows/shatter_window.js';

import * as Fork from './fork.js';
import * as Node from './node.js';
import { Orientation } from './orientation.js';
import { place, place_by_keyboard } from './placement.js';
import { Tree, type WorkspaceList } from './tree.js';

export interface MoveByCursor {
    orientation: Orientation;
    swap: boolean;
}

interface MoveByKeyboard {
    src: Mtk.Rectangle;
}

interface MoveByAuto {
    auto: 0;
}

export type MoveBy = MoveByCursor | MoveByKeyboard | MoveByAuto;

interface Request {
    parent: Fork.Fork;
    rect: Mtk.Rectangle;
}

export interface TreeEnv {
    readonly workspaces: WorkspaceList;
    readonly sizes: LayoutSizes;
    has_window(window: WindowId): boolean;
    has_focus(window: WindowId): boolean;
    primary_monitor(): MonitorID;
    work_area(monitor: MonitorID): Mtk.Rectangle;
    smart_gaps(): boolean;
    workspaces_only_on_primary(): boolean;
    active_workspace(): object;
    warn(message: string): void;
}

export class Forest {
    constructor(readonly env: TreeEnv) {}

    requested: Map<WindowId, Request> = new Map();

    stack_updates: Array<[Node.NodeLeaf, Fork.Fork]> = [];

    forks: Set<Fork.Fork> = new Set();

    private readonly _trees: Set<Tree> = new Set();

    parent_of(child: Fork.Fork): Fork.Fork | null {
        return child.parent;
    }

    fork_of(window: ShatterWindow): Fork.Fork | null {
        return window.leaf?.parent ?? null;
    }

    is_tiled(window: ShatterWindow): boolean {
        return this.fork_of(window) !== null;
    }

    siblings(a: ShatterWindow, b: ShatterWindow): Fork.Fork | null {
        const fork = this.fork_of(a);
        return fork !== null && fork === this.fork_of(b) ? fork : null;
    }

    sibling_of(window: ShatterWindow): ShatterWindow | null {
        const fork = this.fork_of(window);
        if (!fork?.right) return null;

        const left = fork.left.lone_window();
        const right = fork.right.lone_window();
        if (left === null || right === null) return null;

        return left === window ? right : right === window ? left : null;
    }

    stack_of(window: ShatterWindow): [Fork.Fork, Node.Node<Node.NodeLeaf>, boolean] | null {
        const fork = this.fork_of(window);
        if (!fork) return null;

        if (fork.left.is_in_stack(window.id)) return [fork, fork.left, true];
        if (fork.right?.is_in_stack(window.id)) return [fork, fork.right, false];
        return null;
    }

    bar_of(window: ShatterWindow): Node.TabBar | null {
        return this.stack_of(window)?.[1].inner.bar ?? null;
    }

    *bars(): Generator<Node.TabBar, void> {
        for (const tree of this._trees) {
            for (const side of this.iter(tree.root)) {
                if (side.is_leaf() && side.inner.bar) yield side.inner.bar;
            }
        }
    }

    *tiled(): Generator<[ShatterWindow, Fork.Fork], void> {
        for (const fork of this.forks) {
            for (const side of [fork.left, fork.right]) {
                if (side?.is_leaf()) {
                    for (const window of side.inner.windows) yield [window, fork];
                }
            }
        }
    }

    on_attach: (window: ShatterWindow) => void = () => {};

    on_detach: (child: ShatterWindow) => void = () => {};

    attach_fork(fork: Fork.Fork, window: ShatterWindow, is_left: boolean) {
        const node = Node.Node.window(window);

        if (fork.right) {
            const orientation = fork.orientation;
            const ratio = fork.length_left / fork.length();

            fork.rebalance_orientation();
            fork.orientation_changed = false;
            fork.set_ratio(fork.length() / 2);

            const area = is_left ? fork.area_of_right(this.env.sizes) : fork.area_of_left(this.env.sizes);
            const sides = this.create_fork(fork.left, fork.right, area, fork.tree, orientation);
            sides.set_ratio(Math.round(ratio * sides.length()));

            if (is_left) {
                fork.right = Node.Node.fork(sides);
                fork.left = node;
            } else {
                fork.left = Node.Node.fork(sides);
                fork.right = node;
            }
        } else if (is_left) {
            fork.right = fork.left;
            fork.left = node;
        } else {
            fork.right = node;
        }

        this.on_attach(window);
    }

    attach_stack(
        stack: Node.NodeLeaf,
        fork: Fork.Fork,
        window: ShatterWindow,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        const container = stack.bar;
        if (container) {
            if (this.env.has_window(window.id)) {
                this.on_attach(window);
                stack.insert(window, stack_from_left);

                if (this.env.has_focus(window.id)) {
                    container.activate(window.id);
                }

                return fork;
            } else {
                this.env.warn('attempted to attach window to stack that does not exist');
            }
        } else {
            this.env.warn('attempted to attach to stack that does not exist');
        }

        return null;
    }

    attach_window(
        onto: ShatterWindow,
        window: ShatterWindow,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        const fork = this.fork_of(onto);
        if (!fork) return null;

        const on_left = fork.left.has(onto.id);
        const side = on_left ? fork.left : fork.right;
        if (!side?.is_leaf()) return null;

        if (side.inner.tabbed) return this.attach_stack(side.inner, fork, window, stack_from_left);

        const leaf = Node.Node.window(window);
        if (on_left && !fork.right) {
            fork.right = leaf;
            fork.set_ratio(fork.length() / 2);
            if ('src' in place_by) place_by_keyboard(fork, place_by.src);
        } else {
            const area = on_left ? fork.area_of_left(this.env.sizes) : fork.area_of_right(this.env.sizes);
            const split = this.create_fork(side, leaf, area, fork.tree);
            if (on_left) {
                fork.left = Node.Node.fork(split);
            } else {
                fork.right = Node.Node.fork(split);
            }
            place(split, place_by);
        }

        this.on_attach(window);
        return fork;
    }

    connect_on_attach(callback: (window: ShatterWindow) => void): this {
        this.on_attach = callback;
        return this;
    }

    connect_on_detach(callback: (child: ShatterWindow) => void): this {
        this.on_detach = callback;
        return this;
    }

    create_fork(
        left: Node.Node,
        right: Node.Node | null,
        area: Mtk.Rectangle,
        root: Tree,
        orientation: Orientation = area.width > area.height ? Orientation.HORIZONTAL : Orientation.VERTICAL,
    ): Fork.Fork {
        const fork = new Fork.Fork(left, right, area, root, orientation);
        this.forks.add(fork);
        return fork;
    }

    add_tree(window: ShatterWindow, area: Mtk.Rectangle, id: MonitorWorkspaceID): Tree {
        const workspace = this.env.workspaces.at(id[1]) ?? this.env.active_workspace();
        const on_primary = this.env.primary_monitor() === id[0];
        const tree = new Tree(id[0], workspace, on_primary, this.env.workspaces, tree =>
            this.create_fork(Node.Node.window(window), null, area, tree),
        );
        this._trees.add(tree);

        return tree;
    }

    delete_fork(fork: Fork.Fork) {
        this.forks.delete(fork);
        if (fork.is_root) this._trees.delete(fork.tree);
        fork.leave();
    }

    detach(fork: Fork.Fork, window: ShatterWindow, untiling: boolean): Fork.Fork | null {
        if (fork.detached) return null;

        let reflow_fork: Fork.Fork | null = null,
            stack_detach = false;

        const parent = this.parent_of(fork);
        const on_left = fork.left.has(window.id);
        const side = on_left ? fork.left : fork.right?.has(window.id) ? fork.right : null;

        if (side?.is_leaf() && side.inner.windows.length > 1) {
            reflow_fork = fork;
            stack_detach = true;
            side.inner.remove(window.id);
        } else if (side?.is_leaf()) {
            side.inner.bar?.destroy();
            side.inner.bar = null;

            if (on_left) {
                if (parent && fork.right) {
                    reflow_fork = this.reassign_child_to_parent(fork, parent, fork.right);
                } else if (fork.right) {
                    reflow_fork = fork;
                    switch (fork.right.inner.kind) {
                        case Node.NodeKind.FORK:
                            this.reassign_children_to_parent(fork, fork.right.inner.fork);
                            break;
                        default:
                            const detached = fork.right;
                            fork.left = detached;
                            fork.right = null;
                    }
                } else {
                    this.delete_fork(fork);
                }
            } else if (parent) {
                reflow_fork = this.reassign_child_to_parent(fork, parent, fork.left);
            } else {
                reflow_fork = fork;

                switch (fork.left.inner.kind) {
                    case Node.NodeKind.FORK:
                        this.reassign_children_to_parent(fork, fork.left.inner.fork);
                        break;
                    default:
                        fork.right = null;
                        break;
                }
            }
        }

        if (untiling) this.on_detach(window);

        if (reflow_fork && !stack_detach && reflow_fork.right === null) {
            reflow_fork.rebalance_orientation();
        }

        return reflow_fork;
    }

    get trees(): ReadonlySet<Tree> {
        return this._trees;
    }

    find_tree([src_mon, src_work]: MonitorWorkspaceID): Tree | null {
        for (const tree of this._trees) {
            if (tree.monitor == src_mon && tree.is_on(src_work)) return tree;
        }

        return null;
    }

    *iter(start: Fork.Fork) {
        let fork: Fork.Fork | undefined = start.detached ? undefined : start;
        const forks = Array.from<Fork.Fork>({ length: 2 });

        while (fork) {
            {
                if (fork.left.inner.kind === Node.NodeKind.FORK) {
                    const child = fork.left.inner.fork;
                    if (!child.detached) forks.push(child);
                }
                yield fork.left;
            }

            if (fork.right) {
                if (fork.right.inner.kind === Node.NodeKind.FORK) {
                    const child = fork.right.inner.fork;
                    if (!child.detached) forks.push(child);
                }
                yield fork.right;
            }

            fork = forks.pop()!;
        }
    }

    layout(base: Pick<Node.Layout, 'gap_inner_half' | 'tab_height' | 'manually_moved'>): Node.Layout {
        return {
            gap_inner_half: base.gap_inner_half,
            tab_height: () => base.tab_height(),
            manually_moved: () => base.manually_moved(),
            place: (window, parent, rect) => this.record(window, parent, rect),
            restack: (leaf, parent) => {
                this.stack_updates.push([leaf, parent]);
            },
        };
    }

    private record(window_id: WindowId, parent: Fork.Fork, rect: Mtk.Rectangle) {
        this.requested.set(window_id, {
            parent: parent,
            rect: rect,
        });
    }

    private reassign_child_to_parent(child: Fork.Fork, parent: Fork.Fork, side: Node.Node): Fork.Fork | null {
        if (parent.detached) return null;

        if (parent.left.is_fork(child)) {
            parent.left = side;
        } else {
            parent.right = side;
        }

        this.delete_fork(child);

        return parent;
    }

    reassign_to_parent(child: Fork.Fork, reassign: Node.Node) {
        const p_fork = this.parent_of(child);
        if (p_fork) {
            if (p_fork.left.is_fork(child)) {
                p_fork.left = reassign;
            } else {
                p_fork.right = reassign;
            }

            this.delete_fork(child);
        }
    }

    private reassign_children_to_parent(p_fork: Fork.Fork, c_fork: Fork.Fork) {
        if (c_fork.detached) {
            this.env.warn(`Fork(${c_fork.id}) does not exist`);
            return;
        }

        const ratio = c_fork.length_left / c_fork.length();

        p_fork.left = c_fork.left;
        p_fork.right = c_fork.right;
        p_fork.orientation = c_fork.orientation;
        p_fork.orientation_changed = false;
        p_fork.set_ratio(Math.round(ratio * p_fork.length()));

        this.delete_fork(c_fork);
    }
}
