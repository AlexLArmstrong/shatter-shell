/**
 * Resizing the tree around a window that the user resized: the forks around it take the change, from
 * the one that holds it up to the one whose split the window's edge moved.
 */

import type { Forest } from './forest.js';
import type { Fork } from './fork.js';
import type { Layout } from './node.js';

import { contains_rect, type Rect } from './geom.js';
import * as movement from './movement.js';

const { Movement } = movement;
const { DOWN, UP, LEFT, RIGHT } = Movement;

/** Resize a window from a given fork based on a supplied movement. */
/** Resizes the tree around a window, as the window was resized by `movement` to `crect` */
export function resize(
    forest: Forest,
    layout: Layout,
    fork_c: Fork,
    win_e: WindowId,
    movement: movement.Movement,
    crect: Rect,
) {
    const is_left = fork_c.left.has(win_e);
    if ((movement & Movement.SHRINK) != 0) {
        shrink_sibling(forest, layout, fork_c, is_left, movement, crect);
    } else {
        grow_sibling(forest, layout, fork_c, is_left, movement, crect);
    }
}

/** Grows a sibling a fork. */
function grow_sibling(
    forest: Forest,
    layout: Layout,
    fork_c: Fork,
    is_left: boolean,
    movement: movement.Movement,
    crect: Rect,
) {
    const resize_fork = () => resize_fork_(forest, layout, fork_c, crect, movement, false);

    if (fork_c.is_horizontal()) {
        if ((movement & (DOWN | UP)) != 0) {
            resize_fork();
        } else if (is_left) {
            if ((movement & RIGHT) != 0) {
                readjust_fork_ratio_by_left(layout, crect.width, fork_c);
            } else {
                resize_fork();
            }
        } else if ((movement & RIGHT) != 0) {
            resize_fork();
        } else {
            readjust_fork_ratio_by_right(layout, crect.width, fork_c, fork_c.area.width);
        }
    } else {
        if ((movement & (LEFT | RIGHT)) != 0) {
            resize_fork();
        } else if (is_left) {
            if ((movement & DOWN) != 0) {
                readjust_fork_ratio_by_left(layout, crect.height, fork_c);
            } else {
                resize_fork();
            }
        } else if ((movement & DOWN) != 0) {
            resize_fork();
        } else {
            readjust_fork_ratio_by_right(layout, crect.height, fork_c, fork_c.area.height);
        }
    }
}

/** Shrinks the sibling of a fork, possibly shrinking the fork itself */
function shrink_sibling(
    forest: Forest,
    layout: Layout,
    fork_c: Fork,
    is_left: boolean,
    movement: movement.Movement,
    crect: Rect,
) {
    const resize_fork = () => resize_fork_(forest, layout, fork_c, crect, movement, true);
    if (fork_c.is_horizontal()) {
        if ((movement & (DOWN | UP)) != 0) {
            resize_fork();
        } else if (is_left) {
            if ((movement & LEFT) != 0) {
                readjust_fork_ratio_by_left(layout, crect.width, fork_c);
            } else {
                resize_fork();
            }
        } else if ((movement & LEFT) != 0) {
            resize_fork();
        } else {
            readjust_fork_ratio_by_right(layout, crect.width, fork_c, fork_c.area.width);
        }
    } else {
        if ((movement & (LEFT | RIGHT)) != 0) {
            resize_fork();
        } else if (is_left) {
            if ((movement & UP) != 0) {
                readjust_fork_ratio_by_left(layout, crect.height, fork_c);
            } else {
                resize_fork();
            }
        } else if ((movement & UP) != 0) {
            resize_fork();
        } else {
            readjust_fork_ratio_by_right(layout, crect.height, fork_c, fork_c.area.height);
        }
    }
}

/** Resizes a fork in the direction that a movement requests */
function resize_fork_(
    forest: Forest,
    layout: Layout,
    child_e: Fork,
    crect: Rect,
    mov: movement.Movement,
    shrunk: boolean,
) {
    let parent = forest.parent_of(child_e);
    let child = child_e;

    if (!parent) {
        child.measure(layout, child.area);
        return;
    }

    if (child_e.detached) return;
    const src_node = child_e;

    let is_left: boolean = child.left.is_fork(child_e),
        length: number;

    while (parent !== null) {
        child = parent;
        is_left = child.left.is_fork(child_e);

        if (contains_rect(child.area, crect)) {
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
        parent = forest.parent_of(child_e);
    }

    if (child.is_horizontal()) {
        length = is_left ? crect.x + crect.width - child.area.x : crect.x - child.area.x;
    } else {
        length = is_left ? crect.y + crect.height - child.area.y : child.area.height - crect.height;
    }

    child.set_ratio(length);

    child.measure(layout, child.area);
}

/** Readjusts the division of space between the left and right siblings of a fork */
function readjust_fork_ratio_by_left(layout: Layout, left_length: number, fork: Fork) {
    fork.set_ratio(left_length).measure(layout, fork.area);
}

/** Readjusts the division of space between the left and right siblings of a fork
 *
 * Determines the size of the left sibling based on the new length of the right sibling
 */
function readjust_fork_ratio_by_right(layout: Layout, right_length: number, fork: Fork, fork_length: number) {
    readjust_fork_ratio_by_left(layout, fork_length - right_length, fork);
}
