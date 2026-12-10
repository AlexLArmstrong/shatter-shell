import Mtk from 'gi://Mtk';

import type { WindowID } from '../common/ids.js';
import type { ShatterWindow } from '../windows/shatter_window.js';
import type { Layout } from './layout.js';
import type { TabBar } from './tab_bar.js';

import { type MtkRectangleJson, rectFromJson, rectToJson } from '../geom.js';
import { Node } from './node.js';

export type LeafJson = {
    kind: 'leaf';
    tabbed: boolean;
    ids: Array<WindowID>;
    active: WindowID;
    rect?: MtkRectangleJson;
};

/** A window, or windows shown one at a time under a tab bar */
export class Leaf extends Node {
    rect: Mtk.Rectangle | null = null;

    private readonly _windows: Array<ShatterWindow>;
    private _active: ShatterWindow;
    private _prev_active: ShatterWindow | null = null;
    private _tab_bar: TabBar | null = null;

    constructor(window: ShatterWindow) {
        super();
        this._windows = [window];
        this._active = window;
    }

    toJson(): LeafJson {
        return {
            kind: 'leaf',
            tabbed: this.tabbed,
            ids: this._windows.map(window => window.id),
            active: this._active.id,
            rect: this.rect ? rectToJson(this.rect) : undefined,
        };
    }

    /**
     * Null once none of its windows are open any more. A leaf that had a tab bar comes back
     * without one, and is added to `tabbed`.
     */
    static fromJson(json: LeafJson, window_of: (id: WindowID) => ShatterWindow | null, tabbed: Leaf[]): Leaf | null {
        const windows = json.ids.map(window_of).filter(window => window !== null);
        const active = window_of(json.active) ?? windows[0];
        if (!active) return null;

        // Built around its active window, so it has no tab that was active before it
        const leaf = new Leaf(active);
        const at = windows.indexOf(active);
        for (const window of windows.slice(0, at).toReversed()) leaf.insert(window, false);
        for (const window of windows.slice(at + 1)) leaf.insert(window, true);
        leaf.rect = json.rect ? rectFromJson(json.rect) : null;
        if (json.tabbed) tabbed.push(leaf);
        return leaf;
    }

    override is_leaf(): this is Leaf {
        return true;
    }

    override has(window: ShatterWindow): this is Leaf {
        return this._windows.includes(window);
    }

    windows_below(): Iterable<ShatterWindow> {
        return this._windows;
    }

    /** The largest minimum size of its windows, plus the tab bar's height when it has tabs */
    minimum_size(layout: Layout): [number, number] {
        if (!this.tabbed) return this._active.minimum_size();

        let width = 0;
        let height = 0;
        for (const window of this._windows) {
            const [window_width, window_height] = window.minimum_size();
            width = Math.max(width, window_width);
            height = Math.max(height, window_height);
        }
        return [width, height + layout.tab_height()];
    }

    lay_out(layout: Layout, area: Mtk.Rectangle) {
        this.rect = area.copy();
        if (this.tabbed) {
            const tab_height = layout.tab_height();
            this.rect.y = Math.trunc(this.rect.y + tab_height);
            this.rect.height = Math.trunc(this.rect.height - tab_height);
        }

        for (const window of this._windows) {
            window.move(this.tabbed ? this.rect : this.rect.copy());
        }

        this._tab_bar?.redraw();
    }

    get windows(): ReadonlyArray<ShatterWindow> {
        return this._windows;
    }

    get active(): ShatterWindow {
        return this._active;
    }

    get prev_active(): ShatterWindow | null {
        return this._prev_active;
    }

    get tab_bar(): TabBar | null {
        return this._tab_bar;
    }

    /** Whether the leaf has a tab bar. */
    get tabbed(): boolean {
        return this._tab_bar !== null;
    }

    /** Gives the leaf a tab bar unless it already has one. */
    create_tab_bar(make: (leaf: Leaf) => TabBar) {
        if (!this._tab_bar) this._tab_bar = make(this);
    }

    /** Removes and destroys the tab bar. */
    destroy_tab_bar() {
        this._tab_bar?.destroy();
        this._tab_bar = null;
    }

    /**
     * Toggles the leaf's tabs: a lone window gets them if `toggled`, and a stack of only one window loses them.
     * Returns whether they changed.
     */
    unstack(toggled: boolean, make: (leaf: Leaf) => TabBar): boolean {
        if (!this.tabbed) {
            if (!toggled) return false;
            this.create_tab_bar(make);
        } else if (this._windows.length === 1) {
            this.destroy_tab_bar();
        } else {
            return false;
        }
        return true;
    }

    find(window: ShatterWindow): number | null {
        const idx = this._windows.indexOf(window);
        return idx === -1 ? null : idx;
    }

    activate(window: ShatterWindow) {
        if (this.find(window) === null) return;

        if (this._active !== window) {
            this._prev_active = this._active;
            this._active = window;
        }

        this._tab_bar?.redraw();
    }

    insert(window: ShatterWindow, at_end: boolean) {
        if (at_end) {
            this._windows.push(window);
        } else {
            this._windows.unshift(window);
        }
        this.parent?.hold_window(this, window);

        this._tab_bar?.redraw();
    }

    remove(window: ShatterWindow): number | null {
        const idx = this.find(window);
        if (idx === null) return null;

        this._windows.splice(idx, 1);
        this.parent?.let_go_window(this, window);

        if (this._prev_active === window) this._prev_active = null;

        if (this._active === window) {
            const next = this._prev_active ?? this._windows[Math.min(idx, this._windows.length - 1)];
            if (next) this._active = next;
            this._prev_active = null;
        }

        this._tab_bar?.redraw();
        return idx;
    }

    replace(old: ShatterWindow, window: ShatterWindow) {
        const idx = this.find(old);
        if (idx === null) return;

        this._windows[idx] = window;
        this.parent?.hold_window(this, window);
        // A window that replaced itself stays linked
        if (this.find(old) === null) this.parent?.let_go_window(this, old);
        if (this._active === old) this._active = window;
        if (this._prev_active === old) this._prev_active = window;

        this._tab_bar?.redraw();
    }

    /** Moves a window left in the stack, or out of it at the left end */
    move_left(window: ShatterWindow): boolean {
        const idx = this.find(window);
        if (idx === null) return false;

        if (idx === 0) {
            this.remove(window);
            return false;
        }

        this.swap(idx - 1, idx);
        return true;
    }

    /** Moves a window right in the stack, or out of it at the right end */
    move_right(window: ShatterWindow): boolean {
        const idx = this.find(window);
        if (idx === null) return false;

        if (idx === this._windows.length - 1) {
            this.remove(window);
            return false;
        }

        this.swap(idx + 1, idx);
        return true;
    }

    /** Moves a window's tab to `index`, clamped to the tabs there are, and keeps it in the leaf */
    move_to(window: ShatterWindow, index: number) {
        const from = this.find(window);
        if (from === null) return;

        const to = Math.max(0, Math.min(this._windows.length - 1, index));
        if (to === from) return;

        this._windows.splice(from, 1);
        this._windows.splice(to, 0, window);
        this._tab_bar?.redraw();
    }

    private swap(from: number, to: number) {
        const a = this._windows[from];
        const b = this._windows[to];
        if (a === undefined || b === undefined) return;

        this._windows[from] = b;
        this._windows[to] = a;
        this._tab_bar?.redraw();
    }
}
