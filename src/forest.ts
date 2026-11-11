import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Window } from './core/window.js';
import type { Ext } from './extension.js';
import type { MutterWindow } from './gnome/mutter_window.js';

import * as arena from './arena.js';
import * as geom from './core/geom.js';
import * as movement from './core/movement.js';
import * as Fork from './fork.js';
import { Log } from './log.js';
import * as Node from './node.js';
import { Stack } from './stack.js';

const { Arena } = arena;
const { Movement } = movement;

const { DOWN, UP, LEFT, RIGHT } = Movement;

export interface MoveByCursor {
    orientation: Clutter.Orientation;
    swap: boolean;
}

interface MoveByKeyboard {
    src: Mtk.Rectangle;
}

interface MoveByAuto {
    auto: 0;
}

export type MoveBy = MoveByCursor | MoveByKeyboard | MoveByAuto;

/** A request to move a window into a new location. */
interface Request {
    parent: Fork.Fork;
    rect: Mtk.Rectangle;
}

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
export class Forest {
    /** Stores window positions that have been requested. */
    requested: Map<WindowId, Request> = new Map();

    /** Stores stacks which must have their containers redrawn */
    stack_updates: Array<[Node.NodeStack, Fork.Fork]> = [];

    /** Every fork of every tree */
    forks: Set<Fork.Fork> = new Set();

    /** The tab bars of the leaves that have tabs, by NodeStack.idx */
    stacks: arena.Arena<Stack> = new Arena();

    /**
     * The fork that holds this fork, if any. It's looked up in the tree rather than stored, so that it
     * can never disagree with it.
     */
    parent_of(child: Fork.Fork): Fork.Fork | null {
        for (const fork of this.forks) {
            if (fork.left.is_fork(child) || fork.right?.is_fork(child)) return fork;
        }

        return null;
    }

    /**
     * The fork that holds the leaf of this window, if it's tiled. It's looked up in the tree rather than
     * stored, so that it can never disagree with it.
     */
    fork_of(window: WindowId): Fork.Fork | null {
        for (const fork of this.forks) {
            if (fork.left.has(window) || fork.right?.has(window)) return fork;
        }

        return null;
    }

    /** Every tiled window, with the fork that holds its leaf */
    *tiled(): Generator<[WindowId, Fork.Fork], void> {
        for (const fork of this.forks) {
            for (const branch of [fork.left, fork.right]) {
                if (branch?.is_leaf()) {
                    for (const window of branch.inner.entities) yield [window, fork];
                }
            }
        }
    }

    /** The Stack that draws a leaf, which only one with tabs has */
    view_of(leaf: Node.NodeStack): Stack | null {
        return leaf.idx === null ? null : this.stacks.get(leaf.idx);
    }

    /**
     * The callback to execute when a window starts being tiled. It isn't called when a tiled window
     * only moves to another place in the tree.
     */
    on_attach: (window: WindowId) => void = () => {};

    /** Likewise for detachments */
    on_detach: (child: WindowId) => void = () => {};

    measure(ext: Ext, fork: Fork.Fork, area: Mtk.Rectangle) {
        fork.measure(this, ext, area, this.on_record());
    }

    /** Measures and arranges windows in the tree from the given fork to the specified area. */
    tile(ext: Ext, fork: Fork.Fork, area: Mtk.Rectangle) {
        this.measure(ext, fork, area);
        this.arrange(ext);
    }

    /** Place all windows into their calculated positions. */
    arrange(ext: Ext) {
        for (const [entity, r] of this.requested) {
            const window = ext.windows.get(entity);
            if (!window) continue;

            let on_complete = () => {
                if (!window.handle.actor_exists()) return;
            };

            if (ext.tiler.window !== null) {
                if (ext.tiler.window === entity) {
                    on_complete = () => {
                        ext.set_overlay(window.handle.rect());

                        if (!window.handle.actor_exists()) return;
                    };
                }
            }

            move_window(ext, window, r.rect, on_complete);
        }

        this.requested.clear();

        for (const [stack] of this.stack_updates.splice(0)) {
            ext.auto_tiler?.update_stack(ext, stack);
        }
    }

    attach_fork(ext: Ext, fork: Fork.Fork, window: WindowId, is_left: boolean) {
        const node = Node.Node.window(window);

        if (is_left) {
            if (fork.right) {
                fork.right = Node.Node.fork(
                    this.create_fork(fork.left, fork.right, fork.area_of_right(ext), fork.root),
                );
            } else {
                fork.right = fork.left;
            }

            fork.left = node;
        } else {
            if (fork.right) {
                fork.left = Node.Node.fork(this.create_fork(fork.left, fork.right, fork.area_of_left(ext), fork.root));
            }

            fork.right = node;
        }

        this.on_attach(window);
    }

    attach_stack(
        ext: Ext,
        stack: Node.NodeStack,
        fork: Fork.Fork,
        new_entity: WindowId,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        const container = this.view_of(stack);
        if (container) {
            const window = ext.windows.get(new_entity);
            if (window) {
                this.on_attach(new_entity);
                Node.stack_insert(ext, stack, new_entity, stack_from_left);

                if (window.handle.meta.has_focus()) {
                    container.activate(new_entity);
                }

                return fork;
            } else {
                Log.warn('attempted to attach window to stack that does not exist');
            }
        } else {
            Log.warn('attempted to attach to stack that does not exist');
        }

        return null;
    }

    /** Attaches a `new` window to the fork which `onto` is attached to. */
    attach_window(
        ext: Ext,
        onto_entity: WindowId,
        new_entity: WindowId,
        place_by: MoveBy,
        stack_from_left: boolean,
    ): Fork.Fork | null {
        /** Place a window in a fork based on where the window was originally located */
        function place_by_keyboard(fork: Fork.Fork, src: Mtk.Rectangle, left: Mtk.Rectangle, right: Mtk.Rectangle) {
            const from: [number, number] = [src.x + src.width / 2, src.y + src.height / 2];

            const lside = geom.shortest_side(from, left);
            const rside = geom.shortest_side(from, right);

            if (lside < rside) fork.swap_branches();
        }

        /** By default, new attachments are positioned on the left of a branch */
        function place(place_by: MoveBy, fork: Fork.Fork, left: Mtk.Rectangle, right: Mtk.Rectangle) {
            if ('swap' in place_by) {
                const { orientation, swap } = place_by;
                fork.set_orientation(orientation);
                if (swap) fork.swap_branches();
            } else if ('src' in place_by) {
                place_by_keyboard(fork, place_by.src, left, right);
            }
        }

        /** Fetch two rectangles representing the inner left and right halves of a fork
         *
         * In the case of a vertical fork, the left and right halves are the top and bottom
         */
        function area_of_halves(fork: Fork.Fork): [Mtk.Rectangle, Mtk.Rectangle] {
            const { x, y, width, height } = fork.area;

            return fork.is_horizontal()
                ? [
                      new Mtk.Rectangle({ y, height, width: width / 2, x: x }),
                      new Mtk.Rectangle({ y, height, width: width / 2, x: x + width / 2 }),
                  ]
                : [
                      new Mtk.Rectangle({ x, width, height: height / 2, y: y }),
                      new Mtk.Rectangle({ x, width, height: height / 2, y: y + height / 2 }),
                  ];
        }

        /** Create a fork and place this new fork on the left branch */
        const fork_and_place_on_left = (fork: Fork.Fork): Fork.Fork | null => {
            const area = fork.area_of_left(ext);

            const new_fork = this.create_fork(fork.left, right_node, area, fork.root);

            fork.left = Node.Node.fork(new_fork);

            const [left, right] = area_of_halves(new_fork);
            place(place_by, new_fork, left, right);

            this.on_attach(new_entity);
            return fork;
        };

        /** Create a new fork and place this new fork on the right branch */
        const fork_and_place_on_right = (fork: Fork.Fork, right_branch: Node.Node): Fork.Fork | null => {
            const area = fork.area_of_right(ext);
            const new_fork = this.create_fork(right_branch, right_node, area, fork.root);

            fork.right = Node.Node.fork(new_fork);

            const [left, right] = area_of_halves(new_fork);
            place(place_by, new_fork, left, right);

            this.on_attach(new_entity);
            return fork;
        };

        const right_node = Node.Node.window(new_entity);

        for (const fork of this.forks) {
            if (fork.left.is_window(onto_entity)) {
                if (fork.right) {
                    return fork_and_place_on_left(fork);
                } else {
                    fork.right = right_node;
                    fork.set_ratio(fork.length() / 2);

                    if ('src' in place_by) {
                        const [left, right] = area_of_halves(fork);
                        place_by_keyboard(fork, place_by.src, left, right);
                    }

                    this.on_attach(new_entity);
                    return fork;
                }
            } else if (fork.left.is_in_stack(onto_entity)) {
                const stack = fork.left.inner;
                return this.attach_stack(ext, stack, fork, new_entity, stack_from_left);
            } else if (fork.right) {
                if (fork.right.is_window(onto_entity)) {
                    return fork_and_place_on_right(fork, fork.right);
                } else if (fork.right.is_in_stack(onto_entity)) {
                    const stack = fork.right.inner;
                    return this.attach_stack(ext, stack, fork, new_entity, stack_from_left);
                }
            }
        }

        return null;
    }

    /** Assigns the callback to trigger when a window starts being tiled */
    connect_on_attach(callback: (window: WindowId) => void): this {
        this.on_attach = callback;
        return this;
    }

    connect_on_detach(callback: (child: WindowId) => void): this {
        this.on_detach = callback;
        return this;
    }

    /** Create a new fork */
    create_fork(left: Node.Node, right: Node.Node | null, area: Mtk.Rectangle, root: Fork.Root): Fork.Fork {
        const orientation = area.width > area.height ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL;
        const fork = new Fork.Fork(left, right, area, root, orientation);
        this.forks.add(fork);
        return fork;
    }

    /**
     * Moves every tree `change` pixels further in from its monitor's edges, as the outer gap grew. A
     * smart-gapped tree has no outer gap, so it stays.
     */
    move_in(change: number) {
        for (const fork of this.toplevels()) {
            if (fork.smart_gapped) continue;

            fork.area.x += change;
            fork.area.y += change;
            fork.area.width -= change * 2;
            fork.area.height -= change * 2;
        }
    }

    /** The trees of one window, which are the ones that smart gaps change, with their monitors */
    *lone_trees(): Generator<[Fork.Fork, MonitorID], void> {
        for (const fork of this.toplevels()) {
            if (fork.right === null) yield [fork, fork.monitor];
        }
    }

    /** Create a new top level fork */
    create_toplevel(window: WindowId, area: Mtk.Rectangle, id: MonitorWorkspaceID): Fork.Fork {
        const manager = global.workspace_manager;
        const workspace = manager.get_workspace_by_index(id[1]) ?? manager.get_active_workspace();
        const fork = this.create_fork(Node.Node.window(window), null, area, new Fork.Root(id[0], workspace));
        fork.is_toplevel = true;

        return fork;
    }

    /** Removes a fork that has left the tree */
    delete_fork(fork: Fork.Fork) {
        this.forks.delete(fork);
        fork.detached = true;
    }

    /** Detaches an entity from the a fork, re-arranging the fork's tree as necessary */
    detach(ext: Ext, fork: Fork.Fork, window: WindowId): Fork.Fork | null {
        if (fork.detached) return null;

        // The fork which has been modified, and requires rebalancing
        let reflow_fork: Fork.Fork | null = null,
            // Stack detachments, however, need not rebalance the fork
            stack_detach = false;

        const parent = this.parent_of(fork);
        const on_left = fork.left.has(window);
        const branch = on_left ? fork.left : fork.right?.has(window) ? fork.right : null;

        if (branch?.is_leaf() && branch.inner.entities.length > 1) {
            // The window only leaves its stack, which keeps its place in the tree
            reflow_fork = fork;
            stack_detach = true;
            Node.stack_remove(ext, branch.inner, window);
        } else if (branch?.is_leaf()) {
            // The leaf leaves the tree along with its last window, whether or not it has tabs
            if (branch.inner.idx !== null) this.stacks.remove(branch.inner.idx)?.destroy();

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

        this.on_detach(window);

        if (reflow_fork && !stack_detach) {
            reflow_fork.rebalance_orientation();
        }

        return reflow_fork;
    }

    /** Creates a string representation of every fork in the world */
    fmt(ext: Ext) {
        let fmt = '';

        for (const fork of this.toplevels()) {
            fmt += ' ' + this.display_fork(ext, fork, 1) + '\n';
        }

        return fmt;
    }

    /** The top fork of every tree, which is the one fork that may have a single child */
    *toplevels(): Generator<Fork.Fork, void> {
        for (const fork of this.forks) {
            if (fork.is_toplevel) yield fork;
        }
    }

    /** Finds the top fork of the tree on a monitor and workspace */
    find_toplevel([src_mon, src_work]: MonitorWorkspaceID): Fork.Fork | null {
        for (const fork of this.toplevels()) {
            if (fork.monitor == src_mon && fork.root.is_on(src_work)) return fork;
        }

        return null;
    }

    /** Grows a sibling a fork. */
    private grow_sibling(
        ext: Ext,
        fork_c: Fork.Fork,
        is_left: boolean,
        movement: movement.Movement,
        crect: Mtk.Rectangle,
    ) {
        const resize_fork = () => this.resize_fork_(ext, fork_c, crect, movement, false);

        if (fork_c.is_horizontal()) {
            if ((movement & (DOWN | UP)) != 0) {
                resize_fork();
            } else if (is_left) {
                if ((movement & RIGHT) != 0) {
                    this.readjust_fork_ratio_by_left(ext, crect.width, fork_c);
                } else {
                    resize_fork();
                }
            } else if ((movement & RIGHT) != 0) {
                resize_fork();
            } else {
                this.readjust_fork_ratio_by_right(ext, crect.width, fork_c, fork_c.area.width);
            }
        } else {
            if ((movement & (LEFT | RIGHT)) != 0) {
                resize_fork();
            } else if (is_left) {
                if ((movement & DOWN) != 0) {
                    this.readjust_fork_ratio_by_left(ext, crect.height, fork_c);
                } else {
                    resize_fork();
                }
            } else if ((movement & DOWN) != 0) {
                resize_fork();
            } else {
                this.readjust_fork_ratio_by_right(ext, crect.height, fork_c, fork_c.area.height);
            }
        }
    }

    /** Walks the tree starting at a given fork. */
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

    /** Finds the largest tilable window on a monitor + workspace. */
    largest_window_on(ext: Ext, fork: Fork.Fork): Window<MutterWindow> | null {
        let largest_window = null;
        let largest_size = 0;

        const window_compare = (entity: WindowId) => {
            const window = ext.windows.get(entity);
            if (window && window.is_tilable(ext.rules)) {
                const rect = window.handle.rect();
                const size = rect.width * rect.height;
                if (size > largest_size) {
                    largest_size = size;
                    largest_window = window;
                }
            }
        };

        for (const node of this.iter(fork)) {
            if (node.is_leaf()) window_compare(node.inner.entities[0]!);
        }

        return largest_window;
    }

    /** Resize a window from a given fork based on a supplied movement. */
    resize(ext: Ext, fork_c: Fork.Fork, win_e: WindowId, movement: movement.Movement, crect: Mtk.Rectangle) {
        const is_left = fork_c.left.has(win_e);
        if ((movement & Movement.SHRINK) != 0) {
            this.shrink_sibling(ext, fork_c, is_left, movement, crect);
        } else {
            this.grow_sibling(ext, fork_c, is_left, movement, crect);
        }
    }

    /** Higher order function which forwards record events to our record method. */
    on_record(): (entity: WindowId, parent: Fork.Fork, rect: Mtk.Rectangle) => void {
        return (e, p, a) => this.record(e, p, a);
    }

    /** Records window movements which have been queued. */
    private record(entity: WindowId, parent: Fork.Fork, rect: Mtk.Rectangle) {
        this.requested.set(entity, {
            parent: parent,
            rect: rect,
        });
    }

    /**
     * Reassigns the child of a fork to the parent
     */
    private reassign_child_to_parent(child: Fork.Fork, parent: Fork.Fork, branch: Node.Node): Fork.Fork | null {
        if (parent.detached) return null;

        if (parent.left.is_fork(child)) {
            parent.left = branch;
        } else {
            parent.right = branch;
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

    /**
     * Moves the children of a child fork up to its parent, which takes the child's place
     *
     * Each fork has a left and optional right child
     */
    private reassign_children_to_parent(p_fork: Fork.Fork, c_fork: Fork.Fork) {
        if (c_fork.detached) {
            Log.error(`Fork(${c_fork.id}) does not exist`);
            return;
        }

        p_fork.left = c_fork.left;
        p_fork.right = c_fork.right;

        this.delete_fork(c_fork);
    }

    /** Readjusts the division of space between the left and right siblings of a fork */
    private readjust_fork_ratio_by_left(ext: Ext, left_length: number, fork: Fork.Fork) {
        fork.set_ratio(left_length).measure(this, ext, fork.area, this.on_record());
    }

    /** Readjusts the division of space between the left and right siblings of a fork
     *
     * Determines the size of the left sibling based on the new length of the right sibling
     */
    private readjust_fork_ratio_by_right(ext: Ext, right_length: number, fork: Fork.Fork, fork_length: number) {
        this.readjust_fork_ratio_by_left(ext, fork_length - right_length, fork);
    }

    /** Resizes a fork in the direction that a movement requests */
    private resize_fork_(ext: Ext, child_e: Fork.Fork, crect: Mtk.Rectangle, mov: movement.Movement, shrunk: boolean) {
        let parent = this.parent_of(child_e);
        let child = child_e;

        if (!parent) {
            child.measure(this, ext, child.area, this.on_record());
            return;
        }

        if (child_e.detached) return;
        const src_node = child_e;

        let is_left: boolean = child.left.is_fork(child_e),
            length: number;

        while (parent !== null) {
            child = parent;
            is_left = child.left.is_fork(child_e);

            if (child.area.contains_rect(crect)) {
                if ((mov & UP) !== 0) {
                    if (shrunk) {
                        if (child.area.y + child.area.height > src_node.area.y + src_node.area.height) {
                            break;
                        }
                    } else if (!child.is_horizontal() || !is_left) {
                        break;
                    }
                } else if ((mov & DOWN) !== 0) {
                    if (shrunk) {
                        if (child.area.y < src_node.area.y) {
                            break;
                        }
                    } else if (child.is_horizontal() || is_left) {
                        break;
                    }
                } else if ((mov & LEFT) !== 0) {
                    if (shrunk) {
                        if (child.area.x + child.area.width > src_node.area.x + src_node.area.width) {
                            break;
                        }
                    } else if (!child.is_horizontal() || !is_left) {
                        break;
                    }
                } else if ((mov & RIGHT) !== 0) {
                    if (shrunk) {
                        if (child.area.x < src_node.area.x) {
                            break;
                        }
                    } else if (!child.is_horizontal() || is_left) {
                        break;
                    }
                }
            }

            child_e = parent;
            parent = this.parent_of(child_e);
        }

        if (child.is_horizontal()) {
            length = is_left ? crect.x + crect.width - child.area.x : crect.x - child.area.x;
        } else {
            length = is_left ? crect.y + crect.height - child.area.y : child.area.height - crect.height;
        }

        child.set_ratio(length);

        child.measure(this, ext, child.area, this.on_record());
    }

    /** Shrinks the sibling of a fork, possibly shrinking the fork itself */
    private shrink_sibling(
        ext: Ext,
        fork_c: Fork.Fork,
        is_left: boolean,
        movement: movement.Movement,
        crect: Mtk.Rectangle,
    ) {
        const resize_fork = () => this.resize_fork_(ext, fork_c, crect, movement, true);
        if (fork_c.is_horizontal()) {
            if ((movement & (DOWN | UP)) != 0) {
                resize_fork();
            } else if (is_left) {
                if ((movement & LEFT) != 0) {
                    this.readjust_fork_ratio_by_left(ext, crect.width, fork_c);
                } else {
                    resize_fork();
                }
            } else if ((movement & LEFT) != 0) {
                resize_fork();
            } else {
                this.readjust_fork_ratio_by_right(ext, crect.width, fork_c, fork_c.area.width);
            }
        } else {
            if ((movement & (LEFT | RIGHT)) != 0) {
                resize_fork();
            } else if (is_left) {
                if ((movement & UP) != 0) {
                    this.readjust_fork_ratio_by_left(ext, crect.height, fork_c);
                } else {
                    resize_fork();
                }
            } else if ((movement & UP) != 0) {
                resize_fork();
            } else {
                this.readjust_fork_ratio_by_right(ext, crect.height, fork_c, fork_c.area.height);
            }
        }
    }

    private display_branch(ext: Ext, branch: Node.Node, scope: number): string {
        switch (branch.inner.kind) {
            case Node.NodeKind.FORK:
                const fork = branch.inner.fork;
                return fork.detached ? 'Missing Fork' : this.display_fork(ext, fork, scope + 1);
            case Node.NodeKind.STACK:
                const lone = branch.lone_window();
                if (lone !== null) {
                    const window = ext.windows.get(lone);
                    const area = window ? geom.fmt(window.handle.rect()) : 'unknown area';
                    const parent = ext.auto_tiler?.attached.get(lone);
                    return `Window(${lone}) (${area}; parent: ${parent?.id})`;
                }

                let fmt = 'Stack(';

                for (const entity of branch.inner.entities) {
                    const window = ext.windows.get(entity);
                    fmt += `Window(${entity}) (${window ? geom.fmt(window.handle.rect()) : 'unknown area'}), `;
                }

                return fmt + ')';
        }
    }

    display_fork(ext: Ext, fork: Fork.Fork, scope: number): string {
        let fmt = `Fork(${fork.id}) [${geom.fmt(fork.area)}]: {\n`;

        fmt += ' '.repeat((1 + scope) * 2) + `workspace: (${fork.workspace}),\n`;
        fmt += ' '.repeat((1 + scope) * 2) + `left: ${this.display_branch(ext, fork.left, scope)},\n`;
        fmt += ' '.repeat((1 + scope) * 2) + `parent: ${this.parent_of(fork)?.id},\n`;

        if (fork.right) {
            fmt += ' '.repeat((1 + scope) * 2) + `right: ${this.display_branch(ext, fork.right, scope)},\n`;
        } else if (!fork.is_toplevel) {
            // Only the top fork of a tree may have one child
            fmt += ' '.repeat((1 + scope) * 2) + `right: none, which only a top fork may lack,\n`;
        }

        fmt += ' '.repeat(scope * 2) + '}';
        return fmt;
    }
}

function move_window(ext: Ext, window: Window<MutterWindow>, rect: Mtk.Rectangle, on_complete: () => void) {
    if (!(window.handle.meta instanceof Meta.Window)) {
        Log.error(`attempting to a window entity in a tree which lacks a Meta.Window`);
        return;
    }

    const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();

    if (!actor) {
        Log.warn(`Window(${window.entity}) does not have an actor, and therefore cannot be moved`);
        return;
    }

    ext.gnome_windows.size_signals_block(window);
    window.handle.move(rect, () => {
        on_complete();
        ext.gnome_windows.size_signals_unblock(window);
    });
}
