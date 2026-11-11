import type { Rect } from './core/geom.js';
import type { LayoutSizes } from './core/layout_sizes.js';
import type { NodeStack } from './core/node.js';
import type { Window } from './core/window.js';
import type { MutterWindow } from './gnome/mutter_window.js';
import type * as Settings from './settings.js';

import * as a from './core/arena.js';

const Arena = a.Arena;
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import type { Grab } from './core/grab.js';
import type { TabBars } from './core/node.js';
import type { Windows } from './core/windows.js';
import type { GnomeWindows } from './gnome/gnome_windows.js';
import type { MainLoop } from './gnome/main_loop.js';

import { stack_activate } from './core/leaf.js';

enum TabActive {
    active,
    inactive,
    urgent,
}

export const TAB_HEIGHT_UNSCALED = 43 as const;

/** Space between the tab bar and the window. This is already included in {@link TAB_HEIGHT_UNSCALED}. */
const TAB_SEPARATION_UNSCALED = 3 as const;

interface Tab {
    entity: WindowId;
    button: number;
    button_signal: SignalID | null;
    signals: Array<SignalID>;
}

interface StackWidgets {
    tabs: St.Widget;
}

function stack_widgets_new(): StackWidgets {
    const tabs = new St.BoxLayout({
        style_class: 'shatter-shell-stack',
        x_expand: true,
        accessible_role: Atk.Role.PAGE_TAB_LIST,
    });

    tabs.get_layout_manager()?.set_homogeneous(true);

    return { tabs };
}

const TabButton = GObject.registerClass(
    {
        Signals: { activate: {} },
    },
    class TabButton extends St.Button {
        declare _title: St.Label;
        declare _settings: Settings.ExtensionSettings;

        override _init(window: Window<MutterWindow>, settings: Settings.ExtensionSettings) {
            this._settings = settings;

            const icon = window.handle.icon(Math.floor(TAB_HEIGHT_UNSCALED * 0.4));
            icon.set_x_align(Clutter.ActorAlign.START);
            icon.set_style('padding: 4px; margin-left: 4px;');

            const title = (this._title = new St.Label({
                y_expand: true,
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'padding-left: 4px; padding-right: 4px;',
                text: window.handle.title(),
            }));

            const close_button = new St.Button({
                child: new St.Icon({
                    icon_name: 'window-close-symbolic',
                    icon_size: Math.floor(TAB_HEIGHT_UNSCALED * 0.4),
                    y_align: Clutter.ActorAlign.CENTER,
                }),
                y_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'shatter-shell-window-close',
            });
            const on_close = close_button.connect('clicked', () => {
                window.handle.meta.delete(global.get_current_time());
                close_button.disconnect(on_close);
            });

            const container = new St.BoxLayout({
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'shatter-shell-tab-inner',
            });
            container.add_child(icon);
            container.add_child(title);
            container.add_child(close_button);

            super._init({
                x_expand: true,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                toggle_mode: true,
                child: container,
                accessible_role: Atk.Role.PAGE_TAB,
            });
        }

        set_title(text: string) {
            this._title.text = text;
        }

        set_active(tabActive: TabActive) {
            const hint_color_rgba = this._settings.get_hint_color_rgba();
            this.style = `--accent-color: ${hint_color_rgba};`;

            switch (tabActive) {
                case TabActive.active:
                    this.style_class = 'shatter-shell-tab';
                    this.checked = true;
                    break;
                case TabActive.inactive:
                    // Don't dismiss urgent state
                    const wasUrgent = this.has_style_class_name('shatter-shell-tab-urgent');
                    if (!wasUrgent) {
                        this.style_class = 'shatter-shell-tab';
                        this.checked = false;
                    }
                    break;
                case TabActive.urgent:
                    this.style_class = 'shatter-shell-tab shatter-shell-tab-urgent';
                    this.checked = true;
                    break;
            }
        }
    },
);

export class Stack {
    /**
     * The leaf of the tree that this draws, which holds everything there is to know about the stack:
     * its windows, their order, and which of them is active. A leaf and its Stack are created and
     * destroyed together, and only the functions in node.ts change the leaf.
     */
    readonly node: NodeStack;

    widgets: StackWidgets | null = null;

    /**
     * One tab per window of the leaf, in its order, as last drawn. This only holds each tab's widgets
     * and signals, and sync rebuilds it from the leaf whenever the leaf changes.
     */
    tabs: Array<Tab> = [];

    /** The active window as last drawn, so that sync can tell whether it changed */
    private drawn_active: WindowId | null = null;

    /** The window whose position and size the tab bar follows, with its signals */
    private followed: [Meta.Window, SignalID, SignalID] | null = null;

    buttons: a.Arena<typeof TabButton.prototype> = new Arena();

    tab_height: number;
    tab_separation: number;

    stack_rect: Mtk.Rectangle = new Mtk.Rectangle({ x: 0, y: 0, width: 0, height: 0 });

    private rect: Rect = { x: 0, y: 0, width: 0, height: 0 };

    private restacker: SignalID = global.display.connect('restacked', () => this.restack());

    private focus_watcher: SignalID = global.display.connect('notify::focus-window', () => this.update_focus());

    private tabs_destroy: SignalID;

    constructor(
        node: NodeStack,
        private readonly settings: Settings.ExtensionSettings,
        private readonly sizes: LayoutSizes,
        private readonly windows: Windows<MutterWindow>,
        private readonly tab_bars: TabBars,
        private readonly main_loop: MainLoop,
        private readonly grab: Grab,
        private readonly gnome_windows: GnomeWindows,
    ) {
        this.node = node;
        this.tab_height = TAB_HEIGHT_UNSCALED * this.sizes.scale;
        this.tab_separation = TAB_SEPARATION_UNSCALED * this.sizes.scale;

        this.widgets = stack_widgets_new();

        global.window_group.add_child(this.widgets.tabs);

        this.reposition();

        this.tabs_destroy = this.widgets.tabs.connect('destroy', () => this.recreate_widgets());

        this.follow_active();
    }

    /** The window that is shown, which the leaf decides */
    get active(): WindowId {
        return this.node.active;
    }

    /** The window that was shown before, which the leaf decides */
    get prev_active(): WindowId | null {
        return this.node.prev_active;
    }

    /** The index of the active tab, or -1 if it has none */
    get active_id(): number {
        return this.index_of(this.active);
    }

    private index_of(entity: WindowId): number {
        return this.tabs.findIndex(tab => tab.entity === entity);
    }

    /**
     * Draws the leaf: makes the tabs match its windows, in their order, and shows its active window
     * and hides the others. Only what differs from the last time is changed, so a retile with no
     * change to the leaf leaves its windows alone. Windows that left are released.
     *
     * GnomeForest.update_stack calls this whenever the leaf changes, before the change returns.
     */
    sync() {
        if (!this.widgets) return;

        const windows: Array<Window<MutterWindow>> = [];
        for (const entity of this.node.entities) {
            const window = this.windows.get(entity);
            if (window) windows.push(window);
        }

        const in_windows = (entity: WindowId) => windows.some(window => window.entity === entity);
        const added: Array<WindowId> = [];
        let changed = false;

        for (let idx = this.tabs.length - 1; idx >= 0; idx -= 1) {
            const tab = this.tabs[idx];
            if (tab && !in_windows(tab.entity)) {
                this.remove_tab_component(tab, idx);
                changed = true;
            }
        }

        for (const window of windows) {
            if (this.index_of(window.entity) === -1) {
                this.add_tab(window);
                added.push(window.entity);
                changed = true;
            }
        }

        const ordered: Array<Tab> = [];
        for (const window of windows) {
            const tab = this.tabs[this.index_of(window.entity)];
            if (tab) ordered.push(tab);
        }
        this.tabs = ordered;

        for (const [idx, tab] of this.tabs.entries()) {
            const button = this.buttons.get(tab.button);
            if (button) this.widgets.tabs.set_child_at_index(button, idx);
        }

        if (this.drawn_active === null || this.drawn_active !== this.active) {
            this.follow_active();
            changed = true;
        }

        if (changed) this.show_active(added);
    }

    /** Adds a tab for the window, without changing whether the window is shown */
    private add_tab(window: Window<MutterWindow>) {
        if (!this.widgets) return;

        const entity = window.entity;
        const active = entity === this.active;

        const button = new TabButton(window, this.settings);
        button.natural_height = this.tab_height - this.tab_separation;
        button.set_active(active ? TabActive.active : TabActive.inactive);
        const id = this.buttons.insert(button);

        const tab: Tab = { entity, signals: [], button: id, button_signal: null };
        this.bind_hint_events(tab);
        this.tabs.push(tab);
        this.update_focus();
        this.watch_signals(tab, window);
        this.widgets.tabs.add_child(button);
    }

    activate_prev() {
        if (this.prev_active !== null) this.activate(this.prev_active);
    }

    /** Shows this window of the stack, by changing the leaf */
    activate(entity: WindowId) {
        stack_activate(this.tab_bars, this.node, entity);
    }

    /**
     * Has each window work out again whether it's shown, which the leaf decides, and marks the active
     * tab. Windows on another workspace are shown by mutter along with it, so the tab bar only shows
     * where the stack may.
     *
     * The windows of tabs that were only just added change straight away rather than fade, so that a
     * window joining the stack behind the active one is never seen.
     */
    private show_active(added: Array<WindowId>) {
        if (!this.widgets) return;
        this.widgets.tabs.visible = this.permitted_to_show();
        this.drawn_active = this.active;

        for (const tab of this.tabs) {
            this.window_exec(tab, tab.entity, window => {
                const active = tab.entity === this.active;
                const is_new = added.some(entity => entity === tab.entity);
                window.handle.visibility.update(!is_new);

                this.buttons.get(tab.button)?.set_active(active ? TabActive.active : TabActive.inactive);
            });
        }
    }

    /** Makes the tab bar follow the position and size of the active window, instead of the last one */
    private follow_active() {
        this.unfollow();

        const window = this.windows.get(this.active);
        if (!window) return;

        const on_window_changed = () =>
            this.on_grab(() => {
                const window = this.windows.get(this.active);
                if (window) {
                    this.update_positions(window.handle.meta.get_frame_rect());
                    this.window_changed();
                } else {
                    this.unfollow();
                }
            });

        this.followed = [
            window.handle.meta,
            window.handle.meta.connect('size-changed', on_window_changed),
            window.handle.meta.connect('position-changed', on_window_changed),
        ];
    }

    /** Disconnects from the window that the tab bar follows */
    private unfollow() {
        if (this.followed) {
            const [meta, ...signals] = this.followed;
            for (const signal of signals) meta.disconnect(signal);
        }

        this.followed = null;
    }

    private active_meta(): Meta.Window | undefined {
        return this.windows.get(this.active)?.handle.meta;
    }

    private bind_hint_events(tab: Tab) {
        const settings = this.settings;
        const button = this.buttons.get(tab.button);
        if (button) {
            const change_id = settings.ext.connect('changed', (_, key) => {
                if (key === 'hint-color-rgba') {
                    const active = tab.entity === this.active;
                    button.set_active(active ? TabActive.active : TabActive.inactive);
                }
                return false;
            });
            button.connect('destroy', () => {
                settings.ext.disconnect(change_id);
            });
            const active = tab.entity === this.active;
            button.set_active(active ? TabActive.active : TabActive.inactive);
        }
    }

    /**
     * Disconnects a tab from the stack, and has its window work out again whether it's shown. As it
     * has left the stack, or the stack is gone, it's faded in if it can be shown, and otherwise shown
     * by mutter along with its workspace.
     */
    tab_disconnect(c: Tab) {
        this.unwatch(c);
        this.windows.get(c.entity)?.handle.visibility.update();
    }

    /** Disconnects the signals of a tab, without changing whether its window is shown */
    private unwatch(c: Tab) {
        const window = this.windows.get(c.entity);
        if (window) {
            for (const s of c.signals) window.handle.meta.disconnect(s);
        }

        c.signals = [];

        if (c.button_signal != null) {
            const b = this.buttons.get(c.button);
            if (b) {
                b.disconnect(c.button_signal);
                c.button_signal = null;
            }
        }
    }

    /** Disconnects this stack's signal, and destroys its widgets */
    destroy() {
        global.display.disconnect(this.restacker);
        global.display.disconnect(this.focus_watcher);
        this.unfollow();

        // Disconnect stack signals from each window, which also hands them back, wherever they are
        for (const c of this.tabs) this.tab_disconnect(c);

        for (const b of this.buttons.values()) {
            b.destroy();
        }
        this.buttons.truncate(0);

        if (this.widgets) {
            const tabs = this.widgets.tabs;
            this.widgets = null;
            tabs.destroy();
        }
    }

    private on_grab(or: () => void) {
        const grabbed = this.grab.window;
        if (grabbed !== null) {
            if (grabbed === this.active) {
                if (this.widgets) {
                    const parent = this.widgets.tabs.get_parent();
                    const actor = this.active_meta()?.get_compositor_private<Meta.WindowActor | null>();
                    if (actor && parent) {
                        parent.set_child_below_sibling(this.widgets.tabs, actor);
                    }
                }

                return;
            }
        }

        or();
    }

    /** Workaround for when GNOME Shell destroys our widgets when they're reparented
     *  in an active workspace change. */
    recreate_widgets() {
        if (this.widgets !== null) {
            this.widgets.tabs.disconnect(this.tabs_destroy);
            this.widgets = stack_widgets_new();

            global.window_group.add_child(this.widgets.tabs);

            this.tabs_destroy = this.widgets.tabs.connect('destroy', () => this.recreate_widgets());

            // Only the buttons are rebuilt, and the windows stay as they are
            const tabs = this.tabs.splice(0);
            for (const c of tabs) this.unwatch(c);
            this.buttons.truncate(0);
            for (const c of tabs) {
                const window = this.windows.get(c.entity);
                if (window) this.add_tab(window);
            }

            this.update_positions(this.rect);
            this.restack();
        }
    }

    private remove_tab_component(c: Tab, idx: number) {
        if (!this.widgets) return;

        this.tab_disconnect(c);

        const b = this.buttons.get(c.button);
        if (b) {
            this.widgets.tabs.remove_child(b);
            b.destroy();
            this.buttons.remove(c.button);
        }

        this.tabs.splice(idx, 1);
        this.update_focus();
    }

    /** Repositions the stack, arranging the stack's actors around the active window */
    reposition() {
        if (!this.widgets) return;

        const window = this.windows.get(this.active);
        if (!window) return;

        const actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();
        if (!actor) {
            this.unfollow();
            return;
        }

        const parent = actor.get_parent();

        if (!parent) {
            return;
        }

        const stack_parent = this.widgets.tabs.get_parent();
        if (stack_parent) {
            stack_parent.remove_child(this.widgets.tabs);
        }

        parent.add_child(this.widgets.tabs);

        // Reposition actors on the screen, being careful about not displaying over maximized windows
        if (
            !window.handle.meta.is_fullscreen()
            && !window.handle.is_maximized()
            && !this.gnome_windows.maximized_on_active_display()
        ) {
            parent.set_child_above_sibling(this.widgets.tabs, actor);
        } else {
            parent.set_child_below_sibling(this.widgets.tabs, actor);
        }
    }

    /** Whether the stack is permitted to show on the active workspace. */
    permitted_to_show(): boolean {
        const active = global.workspace_manager.get_active_workspace();
        const window = this.active_meta();
        return window?.located_on_workspace(active) ?? false;
    }

    /**
     * Places the tab bar, and shows it only where the stack may show. This never changes which windows
     * are shown: they do that themselves when the leaf changes, and hide again when mutter shows them,
     * such as on entering their workspace.
     */
    restack() {
        this.on_grab(() => {
            if (!this.widgets) return;

            const permitted = this.permitted_to_show();

            this.widgets.tabs.visible = permitted;

            if (permitted) this.reposition();
        });
    }

    /** Draws the tabs at half opacity unless the stack has the focused window, as libadwaita does with unfocused header bars. */
    private update_focus() {
        const focus_window = global.display.focus_window;
        const focused = this.tabs.some(tab => this.windows.get(tab.entity)?.handle.meta === focus_window);

        for (const tab of this.tabs) {
            const button = this.buttons.get(tab.button);
            if (button) button.opacity = focused ? 255 : 128;
        }
    }

    /** Changes visibility of the stack's actors */
    set_visible(visible: boolean) {
        if (!this.widgets) return;

        this.widgets.tabs.visible = visible;

        if (visible) {
            this.widgets.tabs.show();
        } else {
            this.widgets.tabs.hide();
        }
    }

    /** Updates the dimensions and positions of the stack's actors */
    update_positions(rect: Rect) {
        if (!this.widgets) return;

        this.rect = rect;

        this.tab_height = TAB_HEIGHT_UNSCALED * this.sizes.scale;
        this.tab_separation = TAB_SEPARATION_UNSCALED * this.sizes.scale;

        this.stack_rect = new Mtk.Rectangle({
            x: rect.x,
            y: rect.y - this.tab_height,
            width: rect.width,
            height: rect.height + this.tab_height,
        });

        this.widgets.tabs.x = rect.x;
        this.widgets.tabs.y = this.stack_rect.y;
        this.widgets.tabs.height = this.tab_height - this.tab_separation;
        this.widgets.tabs.width = rect.width;
    }

    private watch_signals(tab: Tab, window: Window<MutterWindow>) {
        const entity = window.entity;
        const widget = this.buttons.get(tab.button);
        if (!widget) return;

        // Detach button signal if it's still attached
        if (tab.button_signal != null) widget.disconnect(tab.button_signal);

        // Connect tab-clicked signal
        tab.button_signal = widget.connect('clicked', () => {
            this.activate(entity);
            this.window_exec(tab, entity, window => {
                this.main_loop.later(() => window.handle.request_activate(false));
                this.reposition();
            });
        });

        // Detach signals if they're still attached
        for (const signal of tab.signals) window.handle.meta.disconnect(signal);

        // Attach new signals
        tab.signals = [
            window.handle.meta.connect('notify::title', () => {
                this.window_exec(tab, entity, window => {
                    this.buttons.get(tab.button)?.set_title(window.handle.title());
                });
            }),

            window.handle.meta.connect('notify::urgent', () => {
                this.window_exec(tab, entity, window => {
                    if (!window.handle.meta.has_focus()) {
                        this.buttons.get(tab.button)?.set_active(TabActive.urgent);
                    }
                });
            }),
        ];
    }

    private window_changed() {
        this.gnome_windows.show_border_on_focused();
    }

    private window_exec(tab: Tab, entity: WindowId, func: (window: Window<MutterWindow>) => void) {
        const window = this.windows.get(entity);
        if (window && window.handle.actor_exists()) {
            func(window);
        } else {
            this.tab_disconnect(tab);
        }
    }
}
