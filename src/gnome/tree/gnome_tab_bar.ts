import Atk from 'gi://Atk';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { NodeLeaf } from '../../core/tree/node.js';
import type { TabBar } from '../../core/tree/node.js';
import type { Grab } from '../../core/windows/grab.js';
import type { Window } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type * as Settings from '../settings/settings.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';

import { TabActive, TabButton } from './tab_button.js';

export const TAB_HEIGHT_UNSCALED = 43 as const;

const TAB_SEPARATION_UNSCALED = 3 as const;

interface Tab {
    id: WindowId;
    button: typeof TabButton.prototype;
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

export class GnomeTabBar implements TabBar {
    readonly node: NodeLeaf;

    widgets: StackWidgets | null = null;

    tabs: Array<Tab> = [];

    private drawn_active: WindowId | null = null;

    private followed: [Meta.Window, SignalID, SignalID] | null = null;

    tab_height: number;
    tab_separation: number;

    stack_rect: Mtk.Rectangle = new Mtk.Rectangle({ x: 0, y: 0, width: 0, height: 0 });

    private rect: Mtk.Rectangle = new Mtk.Rectangle({ x: 0, y: 0, width: 0, height: 0 });

    private restacker: SignalID = global.display.connect('restacked', () => this.restack());

    private focus_watcher: SignalID = global.display.connect('notify::focus-window', () => this.update_focus());

    private tabs_destroy: SignalID;

    constructor(
        node: NodeLeaf,
        private readonly settings: Settings.ExtensionSettings,
        private readonly sizes: LayoutSizes,
        private readonly windows: Windows<GShatterWindow>,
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

    update() {
        this.sync();
        if (this.node.rect) this.update_positions(this.node.rect);
    }

    get active(): WindowId {
        return this.node.active.id;
    }

    get prev_active(): WindowId | null {
        return this.node.prev_active?.id ?? null;
    }

    get active_id(): number {
        return this.index_of(this.active);
    }

    private index_of(window_id: WindowId): number {
        return this.tabs.findIndex(tab => tab.id === window_id);
    }

    sync() {
        if (!this.widgets) return;

        const windows: Array<Window<GShatterWindow>> = [];
        for (const handle of this.node.windows) {
            const window = this.windows.get(handle.id);
            if (window) windows.push(window);
        }

        const in_windows = (window_id: WindowId) => windows.some(window => window.id === window_id);
        const added: Array<WindowId> = [];
        let changed = false;

        for (let idx = this.tabs.length - 1; idx >= 0; idx -= 1) {
            const tab = this.tabs[idx];
            if (tab && !in_windows(tab.id)) {
                this.remove_tab_component(tab, idx);
                changed = true;
            }
        }

        for (const window of windows) {
            if (this.index_of(window.id) === -1) {
                this.add_tab(window);
                added.push(window.id);
                changed = true;
            }
        }

        const ordered: Array<Tab> = [];
        for (const window of windows) {
            const tab = this.tabs[this.index_of(window.id)];
            if (tab) ordered.push(tab);
        }
        this.tabs = ordered;

        for (const [idx, tab] of this.tabs.entries()) {
            this.widgets.tabs.set_child_at_index(tab.button, idx);
        }

        if (this.drawn_active === null || this.drawn_active !== this.active) {
            this.follow_active();
            changed = true;
        }

        if (changed) this.show_active(added);
    }

    private add_tab(window: Window<GShatterWindow>) {
        if (!this.widgets) return;

        const window_id = window.id;
        const active = window_id === this.active;

        const button = new TabButton(window, this.settings);
        button.natural_height = this.tab_height - this.tab_separation;
        button.set_active(active ? TabActive.active : TabActive.inactive);

        const tab: Tab = { id: window_id, signals: [], button, button_signal: null };
        this.bind_hint_events(tab);
        this.tabs.push(tab);
        this.update_focus();
        this.watch_signals(tab, window);
        this.widgets.tabs.add_child(button);
    }

    activate_prev() {
        if (this.prev_active !== null) this.activate(this.prev_active);
    }

    activate(window_id: WindowId) {
        this.node.activate(window_id);
    }

    private show_active(added: Array<WindowId>) {
        if (!this.widgets) return;
        this.widgets.tabs.visible = this.permitted_to_show();
        this.drawn_active = this.active;

        for (const tab of this.tabs) {
            this.window_exec(tab, tab.id, window => {
                const active = tab.id === this.active;
                const is_new = added.some(window_id => window_id === tab.id);
                window.handle.visibility.update(!is_new);

                tab.button.set_active(active ? TabActive.active : TabActive.inactive);
            });
        }
    }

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
        const button = tab.button;
        const change_id = settings.ext.connect('changed', (_, key) => {
            if (key === 'hint-color-rgba') {
                const active = tab.id === this.active;
                button.set_active(active ? TabActive.active : TabActive.inactive);
            }
            return false;
        });
        button.connect('destroy', () => {
            settings.ext.disconnect(change_id);
        });
        const active = tab.id === this.active;
        button.set_active(active ? TabActive.active : TabActive.inactive);
    }

    tab_disconnect(c: Tab) {
        this.unwatch(c);
        this.windows.get(c.id)?.handle.visibility.update();
    }

    private unwatch(c: Tab) {
        const window = this.windows.get(c.id);
        if (window) {
            for (const s of c.signals) window.handle.meta.disconnect(s);
        }

        c.signals = [];

        if (c.button_signal != null) {
            c.button.disconnect(c.button_signal);
            c.button_signal = null;
        }
    }

    destroy() {
        global.display.disconnect(this.restacker);
        global.display.disconnect(this.focus_watcher);
        this.unfollow();

        for (const c of this.tabs) this.tab_disconnect(c);

        for (const c of this.tabs) c.button.destroy();

        if (this.widgets) {
            const tabs = this.widgets.tabs;
            this.widgets = null;
            tabs.destroy();
        }
    }

    private on_grab(or: () => void) {
        const grabbed = this.grab.window;
        if (grabbed !== null) {
            if (grabbed.id === this.active) {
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

    recreate_widgets() {
        if (this.widgets !== null) {
            this.widgets.tabs.disconnect(this.tabs_destroy);
            this.widgets = stack_widgets_new();

            global.window_group.add_child(this.widgets.tabs);

            this.tabs_destroy = this.widgets.tabs.connect('destroy', () => this.recreate_widgets());

            const tabs = this.tabs.splice(0);
            for (const c of tabs) this.unwatch(c);
            for (const c of tabs) {
                const window = this.windows.get(c.id);
                if (window) this.add_tab(window);
            }

            this.update_positions(this.rect);
            this.restack();
        }
    }

    private remove_tab_component(c: Tab, idx: number) {
        if (!this.widgets) return;

        this.tab_disconnect(c);

        this.widgets.tabs.remove_child(c.button);
        c.button.destroy();

        this.tabs.splice(idx, 1);
        this.update_focus();
    }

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

    permitted_to_show(): boolean {
        const active = global.workspace_manager.get_active_workspace();
        const window = this.active_meta();
        return window?.located_on_workspace(active) ?? false;
    }

    restack() {
        this.on_grab(() => {
            if (!this.widgets) return;

            const permitted = this.permitted_to_show();

            this.widgets.tabs.visible = permitted;

            if (permitted) this.reposition();
        });
    }

    private update_focus() {
        const focus_window = global.display.focus_window;
        const focused = this.tabs.some(tab => this.windows.get(tab.id)?.handle.meta === focus_window);

        for (const tab of this.tabs) {
            tab.button.opacity = focused ? 255 : 128;
        }
    }

    set_visible(visible: boolean) {
        if (!this.widgets) return;

        this.widgets.tabs.visible = visible;

        if (visible) {
            this.widgets.tabs.show();
        } else {
            this.widgets.tabs.hide();
        }
    }

    update_positions(rect: Mtk.Rectangle) {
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

    private watch_signals(tab: Tab, window: Window<GShatterWindow>) {
        const window_id = window.id;
        const widget = tab.button;

        if (tab.button_signal != null) widget.disconnect(tab.button_signal);

        tab.button_signal = widget.connect('clicked', () => {
            this.activate(window_id);
            this.window_exec(tab, window_id, window => {
                this.main_loop.later(() => window.handle.request_activate(false));
                this.reposition();
            });
        });

        for (const signal of tab.signals) window.handle.meta.disconnect(signal);

        tab.signals = [
            window.handle.meta.connect('notify::title', () => {
                this.window_exec(tab, window_id, window => {
                    tab.button.set_title(window.handle.title());
                });
            }),

            window.handle.meta.connect('notify::urgent', () => {
                this.window_exec(tab, window_id, window => {
                    if (!window.handle.meta.has_focus()) {
                        tab.button.set_active(TabActive.urgent);
                    }
                });
            }),
        ];
    }

    private window_changed() {
        this.gnome_windows.show_border_on_focused();
    }

    private window_exec(tab: Tab, window_id: WindowId, func: (window: Window<GShatterWindow>) => void) {
        const window = this.windows.get(window_id);
        if (window && window.handle.actor_exists()) {
            func(window);
        } else {
            this.tab_disconnect(tab);
        }
    }
}
