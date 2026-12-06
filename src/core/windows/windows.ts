import Mtk from 'gi://Mtk';

import type { NodeLeaf } from '../tree/node.js';
import type { FocusHistory } from './focus_history.js';
import type { ShatterWindow } from './shatter_window.js';
import type { TilingRules } from './window.js';

import { Err, Ok, type Result } from '../common/result.js';
import { downward_distance, leftward_distance, rightward_distance, upward_distance } from '../geometry/geom.js';
import { Direction } from '../tree/placement.js';
import { Window } from './window.js';

export enum WindowKind {
    Normal,
    Dialog,
    ModalDialog,
    Other,
}

export interface Unmanaged {
    override_redirect: boolean;
    desktop: boolean;
}

export type FocusChange<H extends ShatterWindow> =
    | { kind: 'focused'; window: Window<H> }
    | { kind: 'lost'; activate: boolean }
    | { kind: 'activate' }
    | { kind: 'none' };

export type PreviousFocus = 'none' | 'unmaximize' | 'unmaximize_and_restack';

export interface WorkspaceMove {
    tree: 'settle' | 'tile' | 'none';
    unminimize: boolean;
}

const TOWARD: Record<
    Direction,
    [beyond: (a: Mtk.Rectangle, b: Mtk.Rectangle) => boolean, distance: (a: Mtk.Rectangle, b: Mtk.Rectangle) => number]
> = {
    [Direction.Left]: [(a, b) => a.x < b.x, leftward_distance],
    [Direction.Right]: [(a, b) => a.x > b.x, rightward_distance],
    [Direction.Up]: [(a, b) => a.y < b.y, upward_distance],
    [Direction.Down]: [(a, b) => a.y > b.y, downward_distance],
};

export class Windows<H extends ShatterWindow = ShatterWindow> {
    private readonly all = new Map<number, Window<H>>();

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
        this.all.set(window.id, window);
    }

    delete(id: number): boolean {
        return this.all.delete(id);
    }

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

    previous_focus(
        focused: Window<H>,
        previous: Window<H>,
        previous_shown: boolean,
        previous_stacked: boolean,
    ): PreviousFocus {
        if (previous === focused || !previous_shown) return 'none';
        if (previous.handle.name() === focused.handle.name()) return 'none';
        if (previous.handle.workspace_id() !== focused.handle.workspace_id()) return 'none';

        if (previous.handle.frame().contains_rect(focused.handle.frame())) {
            return previous.handle.is_maximized() ? 'unmaximize' : 'none';
        }

        return previous_stacked ? 'unmaximize_and_restack' : 'none';
    }

    focus_after_stack_close(
        closed: number,
        stack: NodeLeaf,
        current: number | null,
        current_stack: NodeLeaf | null,
        stack_active: number | null,
        remaining: number | null,
    ): number | null {
        if (current === null || !this.has(current)) return null;

        if (stack_active !== null) return current_stack !== stack ? stack_active : null;

        if (remaining !== null && remaining !== closed && remaining !== current) return remaining;

        return null;
    }

    focus_changed(focused: Window<H> | Unmanaged | null, history: FocusHistory): FocusChange<H> {
        if (focused === null) return { kind: 'lost', activate: false };

        if (focused instanceof Window) {
            if (history.is_current(focused.id) || focused.handle.is_minimized()) return { kind: 'none' };
            return { kind: 'focused', window: focused };
        }

        if (focused.override_redirect) return { kind: 'none' };
        if (focused.desktop) return { kind: 'lost', activate: true };
        return { kind: 'activate' };
    }

    attach_target(
        window: Window<H>,
        history: FocusHistory,
        rules: TilingRules,
        tiled: (window: H) => boolean,
    ): Result<Window<H>> {
        const previous = history.previous_to(window.id);
        if (previous === null) return Err('no window has been previously focused');

        const onto = this.get(previous);
        if (!onto) return Err('no focus window');
        if (onto === window) return Err('tiled window and attach window are the same window');
        if (!onto.is_tilable(rules)) return Err('focused window is not tilable');
        if (onto.handle.is_minimized()) return Err('previous window was minimized');
        if (!tiled(onto.handle)) return Err('focused window is not attached');

        const same_place =
            onto.handle.monitor_id() === window.handle.monitor_id()
            && onto.handle.workspace_id() === window.handle.workspace_id();
        return same_place ? Ok(onto) : Err('window is not on the same monitor or workspace');
    }

    to_activate(
        workspace: number,
        focused: Window<H> | null,
        history: FocusHistory,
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

    workspace_moved(window: Window<H>, rules: TilingRules, tiled: boolean): WorkspaceMove {
        if (window.floating) return { tree: 'none', unminimize: false };

        const tree = tiled ? 'settle' : window.is_tilable(rules) ? 'tile' : 'none';
        return { tree, unminimize: window.handle.is_minimized() };
    }

    *rule_changes(rules: TilingRules, tiled: (window: H) => boolean): Generator<[Window<H>, 'tile' | 'untile']> {
        for (const window of this.all.values()) {
            const is_tiled = tiled(window.handle);
            if (window.is_tilable(rules)) {
                if (!is_tiled) yield [window, 'tile'];
            } else if (is_tiled) {
                yield [window, 'untile'];
            }
        }
    }

    *to_auto_tile(rules: TilingRules): Generator<Window<H>> {
        for (const window of this.all.values()) {
            if (window.is_tilable(rules) && !window.handle.is_minimized()) yield window;
        }
    }

    nearest_toward(focused: Window<H>, direction: Direction, candidates: Iterable<Window<H>>): Window<H> | null {
        const from = focused.handle.frame();
        const [beyond, distance] = TOWARD[direction];

        let nearest: Window<H> | null = null;
        let nearest_distance = Infinity;
        for (const window of candidates) {
            const rect = window.handle.frame();
            if (window.handle.is_minimized() || !beyond(rect, from)) continue;

            const d = distance(rect, from);
            if (d < nearest_distance) {
                nearest = window;
                nearest_distance = d;
            }
        }

        return nearest;
    }

    refocus_target(history: FocusHistory): Window<H> | null {
        for (const id of history.recent()) {
            const window = this.get(id);
            if (window) return window;
        }

        return null;
    }
}
