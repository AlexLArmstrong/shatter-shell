import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Forest } from './forest.js';
import type { Fork } from './fork.js';
import type { Layout } from './node.js';

import { Err, Ok, type Result } from '../common/result.js';
import * as Node from './node.js';

export function swap_windows(
    forest: Forest,
    a: ShatterWindow,
    b: ShatterWindow,
): { windows: [ShatterWindow, ShatterWindow]; forks: [Fork, Fork] } | null {
    const a_fork = forest.fork_of(a);
    const b_fork = forest.fork_of(b);
    if (!a_fork || !b_fork) return null;

    const shown = (window: ShatterWindow) => (window.leaf?.tabbed ? window.leaf.active : window);
    a = shown(a);
    b = shown(b);

    const a_fn = a_fork.replace_window(a.id, b);
    const b_fn = b_fork.replace_window(b.id, a);
    if (a_fn) a_fn();
    if (b_fn) b_fn();

    return { windows: [a, b], forks: [a_fork, b_fork] };
}

export function toggle_orientation(
    forest: Forest,
    layout: Layout,
    window: ShatterWindow,
    maximized: boolean,
): Result<void, string> {
    if (maximized) return Err('cannot toggle maximized window');

    const fork = forest.fork_of(window);
    if (!fork) return Err('window is not attached to the tree');
    if (!fork.right) return Ok(void 0);

    fork.toggle_orientation();
    fork.measure(layout, fork.area);

    for (const child of forest.iter(fork)) {
        if (child.inner.kind !== Node.NodeKind.FORK) continue;

        const child_fork = child.inner.fork;
        if (!child_fork.detached) {
            child_fork.rebalance_orientation();
            child_fork.measure(layout, child_fork.area);
        } else {
            forest.env.warn(
                `toggle_orientation: Fork(${child_fork.id}) does not exist to have its orientation toggled`,
            );
        }
    }

    return Ok(void 0);
}
