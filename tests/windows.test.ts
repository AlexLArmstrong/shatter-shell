import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Rect } from '../src/core/geom.js';

import { FocusHistory } from '../src/core/focus_history.js';
import { Direction } from '../src/core/placement.js';
import { type TilingRules, Window } from '../src/core/window.js';
import { WindowKind, Windows } from '../src/core/windows.js';
import { FakeWindow } from './fake_window.js';

const rules: TilingRules = { oversized: () => [0, 0], shall_float: () => false };

/** A window with the fake's defaults, changed by `change` */
function window(id: number, change: (handle: FakeWindow) => void = () => {}) {
    const handle = new FakeWindow(id);
    change(handle);
    return new Window(handle);
}

/** Windows that keep these */
function windows_of(...all: Array<Window<FakeWindow>>) {
    const windows = new Windows<FakeWindow>();
    for (const w of all) windows.add(w);
    return windows;
}

/** A focus history where these windows were focused in turn, on workspace 0 */
function history_of(...ids: Array<number>) {
    const history = new FocusHistory<number>((a, b) => a === b);
    for (const id of ids) history.focused(id, 0);
    return history;
}

const at = (x: number, y: number, width = 100, height = 100): Rect => ({ x, y, width, height });

describe('Windows', () => {
    test('keeps windows by their id', () => {
        const a = window(1);
        const b = window(2);
        const windows = windows_of(a, b);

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
        const windows = windows_of(window(1));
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

    describe('to_unmaximize', () => {
        test('the other maximized windows on the same monitor and workspace that do not float', () => {
            const focused = window(1);
            const covering = window(2, h => (h.maximized = true));
            const elsewhere = window(3, h => {
                h.maximized = true;
                h.workspace = 1;
            });
            const other_monitor = window(4, h => {
                h.maximized = true;
                h.monitor = 1;
            });
            const floating = window(5, h => (h.maximized = true));
            floating.floating = true;
            const not_maximized = window(6);

            const windows = windows_of(focused, covering, elsewhere, other_monitor, floating, not_maximized);
            assert.deepEqual(windows.to_unmaximize(focused, rules), [covering]);
        });

        test('none when the focused window is not tilable, nor the focused window itself', () => {
            const focused = window(1, h => {
                h.normal = false;
                h.maximized = true;
            });
            const covering = window(2, h => (h.maximized = true));
            const windows = windows_of(focused, covering);

            assert.deepEqual(windows.to_unmaximize(focused, rules), []);
            focused.handle.normal = true;
            assert.deepEqual(windows.to_unmaximize(focused, rules), [covering]);
        });
    });

    describe('previous_focus', () => {
        const windows = windows_of();

        test('a maximized window around the focused one is unmaximized', () => {
            const focused = window(1, h => (h.frame = at(10, 10, 50, 50)));
            const previous = window(2, h => {
                h.app_name = 'Other';
                h.frame = at(0, 0, 200, 200);
                h.maximized = true;
            });
            assert.equal(windows.previous_focus(focused, previous, true), 'unmaximize');
            previous.handle.maximized = false;
            assert.equal(windows.previous_focus(focused, previous, true), 'none');
        });

        test('a window in a stack elsewhere is unmaximized and its stack restacked', () => {
            const focused = window(1, h => (h.frame = at(300, 0)));
            const previous = window(2, h => {
                h.app_name = 'Other';
                h.stack = 7;
            });
            assert.equal(windows.previous_focus(focused, previous, true), 'unmaximize_and_restack');
            previous.handle.stack = null;
            assert.equal(windows.previous_focus(focused, previous, true), 'none');
        });

        test('nothing happens to the same window, one of the same app, one on another workspace, or one not shown', () => {
            const focused = window(1, h => (h.frame = at(300, 0)));
            const stacked = (change: (h: FakeWindow) => void) =>
                window(2, h => {
                    h.app_name = 'Other';
                    h.stack = 7;
                    change(h);
                });

            assert.equal(windows.previous_focus(focused, focused, true), 'none');
            assert.equal(
                windows.previous_focus(
                    focused,
                    stacked(h => (h.app_name = 'App')),
                    true,
                ),
                'none',
            );
            assert.equal(
                windows.previous_focus(
                    focused,
                    stacked(h => (h.workspace = 1)),
                    true,
                ),
                'none',
            );
            assert.equal(
                windows.previous_focus(
                    focused,
                    stacked(() => {}),
                    false,
                ),
                'none',
            );
        });
    });

    describe('focus_after_stack_close', () => {
        test('the focus goes back to the stack when it went outside of it', () => {
            const windows = windows_of(window(2, h => (h.stack = null)));
            assert.equal(windows.focus_after_stack_close(1, 7, 2, 3, null), 3);
        });

        test('the focus stays when it is still in the stack', () => {
            const windows = windows_of(window(2, h => (h.stack = 7)));
            assert.equal(windows.focus_after_stack_close(1, 7, 2, 3, null), null);
        });

        test('the focus goes to the window that a dissolved stack left', () => {
            const windows = windows_of(window(2));
            assert.equal(windows.focus_after_stack_close(1, 7, 2, null, 4), 4);
            assert.equal(windows.focus_after_stack_close(1, 7, 2, null, 2), null);
            assert.equal(windows.focus_after_stack_close(1, 7, 2, null, null), null);
        });

        test('nothing when no known window has the focus', () => {
            assert.equal(windows_of().focus_after_stack_close(1, 7, 2, 3, 4), null);
            assert.equal(windows_of().focus_after_stack_close(1, 7, null, 3, 4), null);
        });
    });

    describe('focus_changed', () => {
        const unmanaged = (override_redirect = false, desktop = false) => ({ override_redirect, desktop });

        test('focusing a managed window that is not focused yet, nor minimized', () => {
            const focused = window(1);
            const windows = windows_of(focused);
            assert.deepEqual(windows.focus_changed(focused, true, history_of()), { kind: 'focused', window: focused });
            assert.deepEqual(windows.focus_changed(focused, true, history_of(1)), { kind: 'none' });
            focused.handle.minimized = true;
            assert.deepEqual(windows.focus_changed(focused, true, history_of()), { kind: 'none' });
        });

        test('losing the focus to nothing puts it back while tiling', () => {
            const windows = windows_of();
            assert.deepEqual(windows.focus_changed(null, true, history_of()), { kind: 'refocus' });
            assert.deepEqual(windows.focus_changed(null, false, history_of()), { kind: 'none' });
        });

        test('the desktop gives the focus back while tiling, other unmanaged windows are activated', () => {
            const windows = windows_of();
            assert.deepEqual(windows.focus_changed(unmanaged(false, true), true, history_of()), { kind: 'refocus' });
            assert.deepEqual(windows.focus_changed(unmanaged(false, true), false, history_of()), { kind: 'activate' });
            assert.deepEqual(windows.focus_changed(unmanaged(), true, history_of()), { kind: 'activate' });
        });

        test('popups that bypass the window manager are left alone', () => {
            assert.deepEqual(windows_of().focus_changed(unmanaged(true), true, history_of()), { kind: 'none' });
        });
    });

    describe('refocus_target', () => {
        test('the most recently focused window that is still here', () => {
            const two = window(2);
            const windows = windows_of(two);
            assert.equal(windows.refocus_target(history_of(2, 3)), two);
            assert.equal(windows.refocus_target(history_of(4, 5)), null);
        });
    });

    describe('attach_target', () => {
        const tiled = (id: number) => id !== 9;

        /** The window that had the focus, 1, the new window, 2, and what attach_target says */
        function target(change: (previous: FakeWindow) => void = () => {}, is_tiled = tiled) {
            const previous = window(1, change);
            const fresh = window(2);
            const windows = windows_of(previous, fresh);
            return { previous, result: windows.attach_target(fresh, history_of(1, 2), rules, is_tiled) };
        }

        test('the window that had the focus before', () => {
            const { previous, result } = target();
            assert.deepEqual(result, { ok: true, value: previous });
        });

        test('not when nothing had the focus before', () => {
            const windows = windows_of(window(2));
            const result = windows.attach_target(windows.get(2)!, history_of(2), rules, tiled);
            assert.equal(result.ok, false);
        });

        test('not when that window is not tilable, minimized, tiled, or on the same monitor and workspace', () => {
            assert.equal(target(h => (h.normal = false)).result.ok, false);
            assert.equal(target(h => (h.minimized = true)).result.ok, false);
            assert.equal(
                target(
                    () => {},
                    () => false,
                ).result.ok,
                false,
            );
            assert.equal(target(h => (h.workspace = 1)).result.ok, false);
            assert.equal(target(h => (h.monitor = 1)).result.ok, false);
        });
    });

    describe('to_activate', () => {
        const none = () => [];

        test('the focused window, when it is on the workspace', () => {
            const focused = window(1);
            const windows = windows_of(focused, window(2));
            assert.equal(windows.to_activate(0, focused, history_of(2), none), focused);
        });

        test('else the window last focused on the workspace, if it is still there and not minimized', () => {
            const last = window(2);
            const windows = windows_of(window(1), last);
            assert.equal(windows.to_activate(0, null, history_of(1, 2), none), last);

            last.handle.minimized = true;
            assert.equal(windows.to_activate(0, null, history_of(1, 2), none), null);

            last.handle.minimized = false;
            last.handle.workspace = 1;
            assert.equal(windows.to_activate(0, null, history_of(1, 2), none), null);
        });

        test('else the first window on the workspace that is not minimized, only asking for them then', () => {
            const minimized = window(3, h => (h.minimized = true));
            const shown = window(4);
            const windows = windows_of(minimized, shown);
            let asked = false;
            const on_workspace = () => {
                asked = true;
                return [minimized, shown];
            };

            assert.equal(windows.to_activate(0, null, history_of(), on_workspace), shown);
            assert.equal(asked, true);
        });
    });

    describe('workspace_moved', () => {
        test('a tiled window settles the trees, and a tilable one is tiled', () => {
            const w = window(1);
            assert.deepEqual(windows_of(w).workspace_moved(w, rules, true), { tree: 'settle', unminimize: false });
            assert.deepEqual(windows_of(w).workspace_moved(w, rules, false), { tree: 'tile', unminimize: false });
        });

        test('a window that may not be tiled is left alone, but shown again if minimized', () => {
            const w = window(1, h => {
                h.normal = false;
                h.minimized = true;
            });
            assert.deepEqual(windows_of(w).workspace_moved(w, rules, false), { tree: 'none', unminimize: true });
        });

        test('a floating window is left alone, even if minimized', () => {
            const w = window(1, h => (h.minimized = true));
            w.floating = true;
            assert.deepEqual(windows_of(w).workspace_moved(w, rules, true), { tree: 'none', unminimize: false });
        });
    });

    describe('rule_changes', () => {
        test('tiles the tilable windows that are not tiled, and untiles the tiled ones that may no longer be', () => {
            const stays = window(1);
            const to_tile = window(2);
            const to_untile = window(3, h => (h.normal = false));
            const floats = window(4, h => (h.normal = false));
            const windows = windows_of(stays, to_tile, to_untile, floats);
            const tiled = new Set([1, 3]);

            assert.deepEqual(
                [...windows.rule_changes(rules, id => tiled.has(id))].map(([w, change]) => [w.entity, change]),
                [
                    [2, 'tile'],
                    [3, 'untile'],
                ],
            );
        });
    });

    describe('to_auto_tile', () => {
        test('the tilable windows that are not minimized', () => {
            const windows = windows_of(
                window(1),
                window(2, h => (h.minimized = true)),
                window(3, h => (h.normal = false)),
            );
            assert.deepEqual(
                [...windows.to_auto_tile(rules)].map(w => w.entity),
                [1],
            );
        });
    });

    describe('nearest_toward', () => {
        /** A window at this place */
        const placed = (id: number, x: number, y: number, change: (h: FakeWindow) => void = () => {}) =>
            window(id, h => {
                h.frame = at(x, y);
                change(h);
            });

        test('the nearest window that lies further that way', () => {
            const focused = placed(1, 500, 500);
            const near = placed(2, 300, 500);
            const far = placed(3, 0, 500);
            const right = placed(4, 700, 500);
            const windows = windows_of(focused, near, far, right);
            const all = [focused, far, near, right];

            assert.equal(windows.nearest_toward(focused, Direction.Left, all), near);
            assert.equal(windows.nearest_toward(focused, Direction.Right, all), right);
            assert.equal(windows.nearest_toward(focused, Direction.Up, all), null);
        });

        test('skips minimized windows, and takes the first of two at the same distance', () => {
            const focused = placed(1, 500, 500);
            const minimized = placed(2, 500, 300, h => (h.minimized = true));
            const first = placed(3, 500, 200);
            const second = placed(4, 500, 200);
            const all = [focused, minimized, first, second];

            assert.equal(windows_of(...all).nearest_toward(focused, Direction.Up, all), first);
        });
    });
});
