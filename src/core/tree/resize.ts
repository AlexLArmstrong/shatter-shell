import Mtk from 'gi://Mtk';

import type { Forest } from './forest.js';
import type { Fork } from './fork.js';
import type { Layout } from './node.js';

import * as movement from '../geometry/movement.js';

const { Movement } = movement;
const { DOWN, UP, LEFT, RIGHT } = Movement;

export function resize(
    forest: Forest,
    layout: Layout,
    fork: Fork,
    window: WindowId,
    movement: movement.Movement,
    crect: Mtk.Rectangle,
) {
    const shrunk = (movement & Movement.SHRINK) !== 0;
    const horizontal = fork.is_horizontal();

    const across = horizontal ? UP | DOWN : LEFT | RIGHT;
    const toward = horizontal ? (shrunk ? LEFT : RIGHT) : shrunk ? UP : DOWN;
    const moves_split = (movement & toward) !== 0;
    const is_left = fork.left.has(window);

    if ((movement & across) !== 0 || is_left !== moves_split) {
        resize_fork_(forest, layout, fork, crect, movement, shrunk);
        return;
    }

    const length = horizontal ? crect.width : crect.height;
    if (is_left) {
        readjust_fork_ratio_by_left(layout, length, fork);
    } else {
        readjust_fork_ratio_by_right(layout, length, fork, horizontal ? fork.area.width : fork.area.height);
    }
}

function resize_fork_(
    forest: Forest,
    layout: Layout,
    child_e: Fork,
    crect: Mtk.Rectangle,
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

function readjust_fork_ratio_by_left(layout: Layout, left_length: number, fork: Fork) {
    fork.set_ratio(left_length).measure(layout, fork.area);
}

function readjust_fork_ratio_by_right(layout: Layout, right_length: number, fork: Fork, fork_length: number) {
    readjust_fork_ratio_by_left(layout, fork_length - right_length, fork);
}
