/**
 * Rearranging windows in the trees as the user asks: swapping two windows, and turning a branch the
 * other way
 */

import type { Branch } from './branch.js';
import type { Forest } from './forest.js';
import type { Layout } from './node.js';

import { Err, Ok, type Result } from '../common/result.js';
import * as Node from './node.js';

/**
 * Swaps two tiled windows in the tree. A window in a stack stands for the stack's active window.
 * Returns the windows that swapped, and the branches to lay out again.
 */
export function swap_windows(
    forest: Forest,
    a: WindowId,
    b: WindowId,
): { windows: [WindowId, WindowId]; branches: [Branch, Branch] } | null {
    const a_branch = forest.branch_of(a);
    const b_branch = forest.branch_of(b);
    if (!a_branch || !b_branch) return null;

    const shown = (window: WindowId) => {
        const leaf = forest.leaves.get(window);
        return leaf?.tabbed ? leaf.active : window;
    };
    a = shown(a);
    b = shown(b);

    const a_fn = a_branch.replace_window(a, b);
    const b_fn = b_branch.replace_window(b, a);
    if (a_fn) a_fn();
    if (b_fn) b_fn();

    return { windows: [a, b], branches: [a_branch, b_branch] };
}

/**
 * Turns the branch that holds a window the other way, and the branches below it whichever way suits
 * their areas, and works out where their windows go
 */
export function toggle_orientation(
    forest: Forest,
    layout: Layout,
    window: WindowId,
    maximized: boolean,
): Result<void, string> {
    if (maximized) return Err('cannot toggle maximized window');

    const branch = forest.branch_of(window);
    if (!branch) return Err('window is not attached to the tree');
    if (!branch.right) return Ok(void 0);

    branch.toggle_orientation();
    branch.measure(layout, branch.area);

    for (const child of forest.iter(branch)) {
        if (child.inner.kind !== Node.NodeKind.BRANCH) continue;

        const child_branch = child.inner.branch;
        if (!child_branch.detached) {
            child_branch.rebalance_orientation();
            child_branch.measure(layout, child_branch.area);
        } else {
            forest.env.warn(
                `toggle_orientation: Branch(${child_branch.id}) does not exist to have its orientation toggled`,
            );
        }
    }

    return Ok(void 0);
}
