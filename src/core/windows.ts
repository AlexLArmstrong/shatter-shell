import type { FocusHistory } from './focus_history.js';
import type { TilingRules } from './window.js';
import type { WindowHandle } from './window_handle.js';

import { contains_rect } from './geom.js';
import { Err, Ok, type Result } from './result.js';
import { Window } from './window.js';

/** What kind of window the display server says a window is */
export enum WindowKind {
    Normal,
    Dialog,
    ModalDialog,
    /** Menus, tooltips, docks, the desktop and the like */
    Other,
}

/** A focused window that the extension doesn't manage, as far as focus goes */
export interface Unmanaged {
    /** Whether it's a popup that bypasses the window manager, such as a menu */
    override_redirect: boolean;
    /** Whether it's the desktop */
    desktop: boolean;
}

/** What a change of focus means */
export type FocusChange<H extends WindowHandle> =
    /** A managed window got the focus */
    | { kind: 'focused'; window: Window<H> }
    /** The focus should go back to the window that had it before */
    | { kind: 'refocus' }
    /** An unmanaged window got the focus, and gets activated, which menus such as Steam's need */
    | { kind: 'activate' }
    | { kind: 'none' };

/** What happens to the window that was focused before another one */
export type PreviousFocus = 'none' | 'unmaximize' | 'unmaximize_and_restack';

/** What auto-tiling does when mutter moved a window to another workspace */
export interface WorkspaceMove {
    /** Settle the trees once the workspace changes are over, tile the window there, or nothing */
    tree: 'settle' | 'tile' | 'none';
    /** Whether to show the window again, as it's minimized */
    unminimize: boolean;
}

/**
 * The windows that the extension manages, by id, and the rules for them as a whole.
 *
 * @typeParam H The windows' handle, which the extension's GNOME code reaches through
 */
export class Windows<H extends WindowHandle = WindowHandle> {
    private readonly all = new Map<number, Window<H>>();

    /** Whether windows of this kind are managed: normal windows and dialogs */
    static admits(kind: WindowKind): boolean {
        return kind !== WindowKind.Other;
    }

    get size(): number {
        return this.all.size;
    }

    get(id: number): Window<H> | undefined {
        return this.all.get(id);
    }

    has(id: number): boolean {
        return this.all.has(id);
    }

    values(): MapIterator<Window<H>> {
        return this.all.values();
    }

    entries(): MapIterator<[number, Window<H>]> {
        return this.all.entries();
    }

    add(window: Window<H>) {
        this.all.set(window.entity, window);
    }

    /** Forgets a window, and says whether it was known */
    delete(id: number): boolean {
        return this.all.delete(id);
    }

    /**
     * The windows to unmaximize when `focused` gets the focus, so that they don't cover it: the other
     * maximized windows on its monitor and workspace that don't float. None if it isn't tilable.
     */
    to_unmaximize(focused: Window<H>, rules: TilingRules): Array<Window<H>> {
        if (!focused.is_tilable(rules)) return [];

        const monitor = focused.handle.monitor_id();
        const workspace = focused.handle.workspace_id();

        const covering = [];
        for (const other of this.all.values()) {
            if (
                other !== focused
                && other.handle.monitor_id() === monitor
                && other.handle.workspace_id() === workspace
                && !other.floating
                && other.handle.is_maximized()
            ) {
                covering.push(other);
            }
        }

        return covering;
    }

    /**
     * What happens to the tiled window that had the focus before `focused`, a tilable window. Only one
     * of another app, on the same workspace and still shown, is affected: unmaximized if it's
     * maximized around `focused`, or unmaximized and its stack restacked if it's in a stack elsewhere.
     */
    previous_focus(focused: Window<H>, previous: Window<H>, previous_shown: boolean): PreviousFocus {
        if (previous === focused || !previous_shown) return 'none';
        if (previous.handle.name() === focused.handle.name()) return 'none';
        if (previous.handle.workspace_id() !== focused.handle.workspace_id()) return 'none';

        if (contains_rect(previous.handle.rect(), focused.handle.rect())) {
            return previous.handle.is_maximized() ? 'unmaximize' : 'none';
        }

        return previous.handle.stack !== null ? 'unmaximize_and_restack' : 'none';
    }

    /**
     * The window to focus after `closed`, which was in `stack`, closed, so that the focus stays where
     * the stack was: its active window if the focus went to a window outside of it, or the window that
     * it left when it dissolved. None if the focus can stay where it is.
     *
     * @param current The window that has the focus now
     * @param stack_active The active window of the stack, if the stack is still there
     * @param remaining The one window that's left, if the stack dissolved
     */
    focus_after_stack_close(
        closed: number,
        stack: number,
        current: number | null,
        stack_active: number | null,
        remaining: number | null,
    ): number | null {
        if (current === null) return null;

        const focused = this.get(current);
        if (!focused) return null;

        if (stack_active !== null) return focused.handle.stack !== stack ? stack_active : null;

        if (remaining !== null && remaining !== closed && remaining !== current) return remaining;

        return null;
    }

    /**
     * What it means that mutter focused `focused`: a managed window, a window that isn't managed, or
     * nothing. Losing the focus to nothing, or to the desktop, puts it back on a tiled window while
     * windows are tiled.
     */
    focus_changed(
        focused: Window<H> | Unmanaged | null,
        tiling: boolean,
        history: FocusHistory<number>,
    ): FocusChange<H> {
        if (focused === null) return tiling ? { kind: 'refocus' } : { kind: 'none' };

        if (focused instanceof Window) {
            // Focusing the focused window again, or a minimized one, isn't a change
            if (history.is_current(focused.entity) || focused.handle.is_minimized()) return { kind: 'none' };
            return { kind: 'focused', window: focused };
        }

        if (focused.override_redirect) return { kind: 'none' };
        if (tiling && focused.desktop) return { kind: 'refocus' };
        return { kind: 'activate' };
    }

    /**
     * The window that a new window is tiled beside: the one that had the focus before it, if that
     * one is tilable, not minimized, tiled, and on the same monitor and workspace. Otherwise why not.
     *
     * @param tiled Whether a window is in a tree
     */
    attach_target(
        window: Window<H>,
        history: FocusHistory<number>,
        rules: TilingRules,
        tiled: (window: number) => boolean,
    ): Result<Window<H>, string> {
        const previous = history.previous_to(window.entity);
        if (previous === null) return Err('no window has been previously focused');

        const onto = this.get(previous);
        if (!onto) return Err('no focus window');
        if (onto === window) return Err('tiled window and attach window are the same window');
        if (!onto.is_tilable(rules)) return Err('focused window is not tilable');
        if (onto.handle.is_minimized()) return Err('previous window was minimized');
        if (!tiled(onto.entity)) return Err('focused window is not attached');

        const same_place =
            onto.handle.monitor_id() === window.handle.monitor_id()
            && onto.handle.workspace_id() === window.handle.workspace_id();
        return same_place ? Ok(onto) : Err('window is not on the same monitor or workspace');
    }

    /**
     * The window to activate after switching to `workspace`: the focused one if it's there, else the
     * one last focused there, if it's still there and not minimized, else the first one there that's
     * not minimized.
     *
     * @param focused The focused window, if it's on the workspace
     * @param on_workspace The windows on the workspace, in mutter's order, only read if needed
     */
    to_activate(
        workspace: number,
        focused: Window<H> | null,
        history: FocusHistory<number>,
        on_workspace: () => Iterable<Window<H>>,
    ): Window<H> | null {
        if (focused) return focused;

        const last = history.last_on(workspace);
        const window = last === null ? undefined : this.get(last);
        if (window && window.handle.workspace_id() === workspace && !window.handle.is_minimized()) return window;

        for (const other of on_workspace()) {
            if (!other.handle.is_minimized()) return other;
        }

        return null;
    }

    /**
     * What auto-tiling does when mutter moved a window to another workspace. A tiled window's tree is
     * brought up to date once the workspace changes have settled, as one move may be part of a larger
     * change, such as a workspace being inserted or removed. A tilable window that isn't tiled yet is
     * tiled there. A minimized window that doesn't float is shown again.
     *
     * @param tiled Whether the window is in a tree
     */
    workspace_moved(window: Window<H>, rules: TilingRules, tiled: boolean): WorkspaceMove {
        if (window.floating) return { tree: 'none', unminimize: false };

        const tree = tiled ? 'settle' : window.is_tilable(rules) ? 'tile' : 'none';
        return { tree, unminimize: window.handle.is_minimized() };
    }

    /**
     * The windows to tile and to untile after the rules changed, such as the floating exceptions:
     * those that may be tiled now but aren't, and those that are tiled but may no longer be.
     *
     * @param tiled Whether a window is in a tree
     */
    *rule_changes(rules: TilingRules, tiled: (window: number) => boolean): Generator<[Window<H>, 'tile' | 'untile']> {
        for (const window of this.all.values()) {
            const is_tiled = tiled(window.entity);
            if (window.is_tilable(rules)) {
                if (!is_tiled) yield [window, 'tile'];
            } else if (is_tiled) {
                yield [window, 'untile'];
            }
        }
    }

    /** The windows that are tiled when auto-tiling is switched on: the tilable ones that aren't minimized */
    *to_auto_tile(rules: TilingRules): Generator<Window<H>> {
        for (const window of this.all.values()) {
            if (window.is_tilable(rules) && !window.handle.is_minimized()) yield window;
        }
    }

    /** The window to put the focus back on: the most recently focused one that's still here */
    refocus_target(history: FocusHistory<number>): Window<H> | null {
        for (const id of history.recent()) {
            const window = this.get(id);
            if (window) return window;
        }

        return null;
    }
}
