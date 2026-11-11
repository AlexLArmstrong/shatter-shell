import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Window } from '../src/core/window.js';
import { WindowKind, Windows } from '../src/core/windows.js';
import { FakeWindow } from './fake_window.js';

const window = (id: number) => new Window(new FakeWindow(id));

describe('Windows', () => {
    test('keeps windows by their id', () => {
        const windows = new Windows();
        const a = window(1);
        const b = window(2);
        windows.add(a);
        windows.add(b);

        assert.equal(windows.get(1), a);
        assert.equal(windows.has(2), true);
        assert.equal(windows.get(3), undefined);
        assert.equal(windows.size, 2);
        assert.deepEqual([...windows.values()], [a, b]);
        assert.deepEqual(
            [...windows.entries()],
            [
                [1, a],
                [2, b],
            ],
        );
    });

    test('forgets a window, saying whether it knew it', () => {
        const windows = new Windows();
        windows.add(window(1));
        assert.equal(windows.delete(1), true);
        assert.equal(windows.delete(1), false);
        assert.equal(windows.has(1), false);
    });

    test('manages normal windows and dialogs only', () => {
        assert.equal(Windows.admits(WindowKind.Normal), true);
        assert.equal(Windows.admits(WindowKind.Dialog), true);
        assert.equal(Windows.admits(WindowKind.ModalDialog), true);
        assert.equal(Windows.admits(WindowKind.Other), false);
    });
});
