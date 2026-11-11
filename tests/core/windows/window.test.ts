import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { type TilingRules, Window } from '../../../src/core/windows/window.js';
import { FakeWindow } from '../../fakes/fake_window.js';

/** Rules with no size limit, under which only the class 'Floats' floats */
const rules = (oversized: [number, number] = [0, 0]): TilingRules => ({
    oversized: () => oversized,
    shall_float: wm_class => wm_class === 'Floats',
});

/** A window of the fake's defaults, changed by `change` */
function window(change: (handle: FakeWindow) => void = () => {}) {
    const handle = new FakeWindow(1);
    change(handle);
    return new Window(handle);
}

describe('Window.is_tilable', () => {
    test('a normal, resizable window with a class is tilable', () => {
        assert.equal(window().is_tilable(rules()), true);
    });

    test('the user forcing it to tile wins over everything', () => {
        const w = window(h => (h.normal = false));
        w.force_tile = true;
        w.floating = true;
        assert.equal(w.is_tilable(rules()), true);
    });

    test('the user making it float wins over what it is', () => {
        const w = window();
        w.floating = true;
        assert.equal(w.is_tilable(rules()), false);
    });

    test('a drop-down terminal is not', () => {
        assert.equal(window(h => (h.window_role = 'quake')).is_tilable(rules()), false);
    });

    test('a window that cannot be resized is not', () => {
        const fixed = window(h => (h.limits = { min: [200, 200], max: [200, 200] }));
        assert.equal(fixed.is_tilable(rules()), false);
        const resizable = window(h => (h.limits = { min: [200, 200], max: [400, 400] }));
        assert.equal(resizable.is_tilable(rules()), true);
    });

    test('a window whose minimum size is above the limit is not', () => {
        const big = window(h => (h.limits = { min: [1500, 300], max: null }));
        assert.equal(big.is_tilable(rules([1000, 0])), false);
        assert.equal(big.is_tilable(rules([0, 200])), false);
        assert.equal(big.is_tilable(rules([2000, 400])), true);
        assert.equal(big.is_tilable(rules()), true);
    });

    test('a dialog, a window that skips the taskbar, or a transient window is not', () => {
        assert.equal(window(h => (h.normal = false)).is_tilable(rules()), false);
        assert.equal(window(h => (h.skips = true)).is_tilable(rules()), false);
        assert.equal(window(h => (h.transient = true)).is_tilable(rules()), false);
    });

    test('a window without a class is not', () => {
        assert.equal(window(h => (h.window_class = null)).is_tilable(rules()), false);
    });

    test('an empty class falls back to the app name, for the floating exceptions', () => {
        const unnamed = window(h => {
            h.window_class = ' ';
            h.app_name = 'Floats';
        });
        assert.equal(unnamed.is_tilable(rules()), false);
    });

    test('a class that the floating exceptions name floats', () => {
        assert.equal(window(h => (h.window_class = 'Floats')).is_tilable(rules()), false);
    });
});

describe('Window.app_class', () => {
    test("is the window's class, or its name if the class is empty, or none", () => {
        assert.equal(window().app_class(), 'App');
        assert.equal(window(h => (h.window_class = '')).app_class(), 'App');
        assert.equal(
            window(h => {
                h.window_class = '';
                h.app_name = '';
            }).app_class(),
            null,
        );
        assert.equal(window(h => (h.window_class = null)).app_class(), null);
    });
});

describe('Window.toggle_floating', () => {
    test('floats a window that may be tiled, and forces one that may not to tile', () => {
        const w = window();
        assert.equal(w.toggle_floating(true), 'untile');
        assert.equal(w.floating, true);
        assert.equal(w.force_tile, false);

        assert.equal(w.toggle_floating(false), 'tile');
        assert.equal(w.floating, false);
        assert.equal(w.force_tile, true);
    });
});
