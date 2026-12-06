import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { monitorID, workspaceID } from '../src/core/ids.js';
import { AUTO, at, forest_of } from './fake_tree.js';

describe('Trees', () => {
    test('a tree is found by its monitor and workspace', () => {
        const { forest, w } = forest_of();
        const a = forest.trees.add_tree(w.get(1)!, at(0, 0, 100, 100), [monitorID(0), workspaceID(0)], true);
        const b = forest.trees.add_tree(w.get(2)!, at(0, 0, 100, 100), [monitorID(1), workspaceID(1)], false);

        assert.equal(forest.trees.find_tree([monitorID(0), workspaceID(0)]), a);
        assert.equal(forest.trees.find_tree([monitorID(1), workspaceID(1)]), b);
        assert.equal(forest.trees.find_tree([monitorID(1), workspaceID(0)]), null);
        assert.equal(b.on_primary_display, false);
    });

    test('a tree on a workspace that does not exist is put on the active one', () => {
        const { forest, w } = forest_of();
        const tree = forest.trees.add_tree(w.get(1)!, at(0, 0, 100, 100), [monitorID(0), workspaceID(5)], true);
        assert.equal(tree.root.workspace, 0);
    });

    test('moving in shrinks every tree from each edge, except the smart-gapped ones', () => {
        const { forest, w } = forest_of();
        const a = forest.trees.add_tree(w.get(1)!, at(0, 0, 100, 100), [monitorID(0), workspaceID(0)], true).root;
        const b = forest.trees.add_tree(w.get(2)!, at(0, 0, 100, 100), [monitorID(1), workspaceID(0)], false).root;
        b.smart_gapped = true;

        forest.trees.move_in(8);

        assert.deepEqual(a.area, at(8, 8, 84, 84));
        assert.deepEqual(b.area, at(0, 0, 100, 100));
    });

    test('the lone trees are those of one window, with their monitors', () => {
        const { forest, tabs, w } = forest_of();
        forest.trees.add_tree(w.get(1)!, at(0, 0, 100, 100), [monitorID(0), workspaceID(0)], true);
        const b = forest.trees.add_tree(w.get(2)!, at(0, 0, 100, 100), [monitorID(1), workspaceID(0)], false).root;
        forest.attach_window(tabs, w.get(1)!, w.get(3)!, AUTO, false);

        assert.deepEqual([...forest.trees.lone_trees()], [[b, 1]]);
    });
});
