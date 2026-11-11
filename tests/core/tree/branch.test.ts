import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Rect } from '../../../src/core/geometry/geom.js';
import type { Layout, Leaf } from '../../../src/core/tree/node.js';

import { monitorID, workspaceID } from '../../../src/core/common/ids.js';
import { LayoutSizes } from '../../../src/core/geometry/layout_sizes.js';
import { Branch } from '../../../src/core/tree/branch.js';
import { Node } from '../../../src/core/tree/node.js';
import { Orientation } from '../../../src/core/tree/orientation.js';
import { Root, type WorkspaceList } from '../../../src/core/tree/root.js';

/** Workspaces A and B, at indices 0 and 1, of which a test can remove one */
class FakeWorkspaces implements WorkspaceList {
    all: Array<object> = [{ name: 'A' }, { name: 'B' }];
    index_of(workspace: object) {
        return this.all.indexOf(workspace);
    }
    at(index: number) {
        return this.all[index] ?? null;
    }
    count() {
        return this.all.length;
    }
    append() {
        this.all.push({ name: `${this.all.length}` });
    }
}

/** A layout with a half gap of 4 and tabs 20 high, which keeps what it's told */
class FakeLayout implements Layout {
    readonly gap_inner_half = 4;
    moving = false;
    placed = new Map<number, Rect>();
    restacked: Array<Leaf> = [];
    tab_height() {
        return 20;
    }
    manually_moved() {
        return this.moving;
    }
    place(window: number, _parent: Branch, rect: Rect) {
        this.placed.set(window, { ...rect });
    }
    restack(leaf: Leaf) {
        this.restacked.push(leaf);
    }
}

const at = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

function root() {
    const workspaces = new FakeWorkspaces();
    return { workspaces, root: new Root(monitorID(0), workspaces.all[0]!, true, workspaces) };
}

/** A top branch of windows 1 and 2 in a 1000×500 area */
function two_windows(orientation = Orientation.HORIZONTAL) {
    const branch = new Branch(Node.window(1), Node.window(2), at(0, 0, 1000, 500), root().root, new Map(), orientation);
    branch.is_toplevel = true;
    return branch;
}

describe('Root', () => {
    test('finds the index of its workspace, which stays put when others are removed', () => {
        const { workspaces, root: r } = root();
        assert.equal(r.index(), 0);
        assert.equal(r.is_on(workspaceID(0)), true);

        workspaces.all.unshift({ name: 'new' });
        assert.equal(r.index(), 1);
        assert.equal(r.is_on(workspaceID(1)), true);
    });

    test('says when its workspace is gone, and moves to another by index', () => {
        const { workspaces, root: r } = root();
        r.move_to(workspaceID(1));
        assert.equal(r.workspace, workspaces.all[1]);

        workspaces.all.splice(1, 1);
        assert.equal(r.workspace_exists(), false);
        assert.equal(r.index(), -1);
    });
});

describe('Branch.measure', () => {
    test('splits its area in half between its sides, less the gap', () => {
        const layout = new FakeLayout();
        two_windows().measure(layout, at(0, 0, 1000, 500));
        assert.deepEqual(layout.placed.get(1), at(0, 0, 496, 500));
        assert.deepEqual(layout.placed.get(2), at(504, 0, 496, 500));
    });

    test('splits one above the other when vertical', () => {
        const layout = new FakeLayout();
        two_windows(Orientation.VERTICAL).measure(layout, at(0, 0, 1000, 500));
        assert.deepEqual(layout.placed.get(1), at(0, 0, 1000, 246));
        assert.deepEqual(layout.placed.get(2), at(0, 254, 1000, 246));
    });

    test('a split near the middle stays in the middle, and others snap to 32 pixels', () => {
        const near = two_windows();
        near.length_left = 520;
        const layout = new FakeLayout();
        near.measure(layout, near.area);
        assert.equal(layout.placed.get(1)?.width, 496);

        const down = two_windows();
        down.length_left = 300;
        down.measure(layout, down.area);
        assert.equal(layout.placed.get(1)?.width, 288 - 4);

        const up = two_windows();
        up.length_left = 310;
        up.measure(layout, up.area);
        assert.equal(layout.placed.get(1)?.width, 320 - 4);
    });

    test('a branch with one side gives it all of its area', () => {
        const branch = new Branch(Node.window(1), null, at(0, 0, 1000, 500), root().root, new Map());
        branch.is_toplevel = true;
        const layout = new FakeLayout();
        branch.measure(layout, branch.area);
        assert.deepEqual(layout.placed.get(1), at(0, 0, 1000, 500));
    });

    test('a branch below the top keeps its ratio in its new area', () => {
        const branch = new Branch(Node.window(1), Node.window(2), at(0, 0, 1000, 500), root().root, new Map());
        branch.length_left = 250;
        const layout = new FakeLayout();
        branch.measure(layout, at(0, 0, 2000, 500));
        assert.equal(branch.length_left, 500);
        assert.deepEqual(branch.area, at(0, 0, 2000, 500));
    });

    test('a tabbed leaf keeps room for its tab bar, and asks for it to be placed', () => {
        const stacked = Node.window(1);
        stacked.inner.tabbed = true;
        stacked.inner.entities = [1, 3];
        const branch = new Branch(stacked, Node.window(2), at(0, 0, 1000, 500), root().root, new Map());
        branch.is_toplevel = true;
        const layout = new FakeLayout();

        branch.measure(layout, branch.area);

        assert.deepEqual(layout.placed.get(1), at(0, 20, 496, 480));
        assert.deepEqual(layout.placed.get(3), at(0, 20, 496, 480));
        assert.deepEqual(layout.restacked, [stacked.inner]);
    });

    test('a nested branch is measured in its side', () => {
        const inner = new Branch(
            Node.window(2),
            Node.window(3),
            at(0, 0, 1, 1),
            root().root,
            new Map(),
            Orientation.VERTICAL,
        );
        const branch = new Branch(Node.window(1), Node.branch(inner), at(0, 0, 1000, 500), root().root, new Map());
        branch.is_toplevel = true;
        const layout = new FakeLayout();

        branch.measure(layout, branch.area);

        assert.deepEqual(layout.placed.get(2), at(504, 0, 496, 246));
        assert.deepEqual(layout.placed.get(3), at(504, 254, 496, 246));
    });
});

describe('Branch', () => {
    test('the areas of its sides are split at its left length, less the gap', () => {
        const branch = two_windows();
        branch.length_left = 600;
        const sizes = new LayoutSizes(1);
        sizes.set_gap_inner(2);
        assert.deepEqual(branch.area_of_left(sizes), at(0, 0, 596, 500));
        assert.deepEqual(branch.area_of_right(sizes), at(604, 0, 396, 500));
    });

    test('set_ratio keeps both sides at least 256 pixels', () => {
        const branch = two_windows();
        assert.equal(branch.set_ratio(100).length_left, 256);
        assert.equal(branch.set_ratio(900).length_left, 1000 - 256);
        assert.equal(branch.set_ratio(400.4).length_left, 400);
    });

    test('toggling the orientation swaps the sides every second time', () => {
        const branch = two_windows();
        const [left, right] = [branch.left, branch.right];

        branch.toggle_orientation();
        assert.equal(branch.orientation, Orientation.VERTICAL);
        assert.equal(branch.left, left);

        branch.toggle_orientation();
        assert.equal(branch.orientation, Orientation.HORIZONTAL);
        assert.equal(branch.left, right);
        assert.equal(branch.right, left);
    });

    test('rebalancing splits along the longer side', () => {
        const branch = new Branch(Node.window(1), Node.window(2), at(0, 0, 500, 1000), root().root, new Map());
        branch.rebalance_orientation();
        assert.equal(branch.orientation, Orientation.VERTICAL);
        assert.equal(branch.orientation_changed, true);
    });
});
