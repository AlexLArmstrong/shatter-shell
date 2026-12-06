import Meta from 'gi://Meta';

import type { Startup } from '../../core/common/startup.js';
import type { TreeEnv } from '../../core/tree/forest.js';
import type { ShatterWindow } from '../../core/windows/shatter_window.js';
import type { Window } from '../../core/windows/window.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { MutterDesktop } from '../desktop/mutter_desktop.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GShatterWindow, StackLookup } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { GnomeForest } from './gnome_forest.js';

import { Forest } from '../../core/tree/forest.js';
import { GnomeTabBar } from './gnome_tab_bar.js';

export class GnomeAutoTiling implements StackLookup {
    gnome_forest: GnomeForest | null = null;

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<GShatterWindow>,
        private readonly startup: Startup,
        private readonly tree_env: TreeEnv,
        private readonly gnome_windows: GnomeWindows,
        private readonly make_gnome_forest: (forest: Forest) => GnomeForest,
    ) {}

    tabs_of(window: ShatterWindow): { tab_height: number; hides: boolean } | null {
        const forest = this.gnome_forest?.forest;
        const leaf = forest?.stack_of(window)?.[1].inner;
        const bar = leaf?.bar;
        return leaf && bar instanceof GnomeTabBar
            ? { tab_height: bar.tab_height, hides: leaf.active !== window }
            : null;
    }

    listen() {
        const events = this.gnome_windows.events;

        events.on('created', (window, actor, focus) => this.on_created(window, actor, focus));
        events.on('destroyed', window => this.gnome_forest?.on_destroyed(window));
        events.on('focused', window => this.gnome_forest?.on_focused(window));
        events.on('focus_lost', () => {
            if (!this.gnome_forest) return false;

            this.gnome_windows.refocus();
            return true;
        });
        events.on('maximized', window => this.gnome_forest?.on_maximized(window));
        events.on('fullscreened', window => this.gnome_forest?.on_fullscreened(window));
        events.on('resized', window => this.gnome_forest?.on_resized(window));
        events.on('minimized', window => this.gnome_forest?.on_minimized(window));
        events.on('tilable_changed', (window, tilable) => this.gnome_forest?.on_tilable_changed(window, tilable));
    }

    private on_created(win: Window<GShatterWindow>, actor: Meta.WindowActor, focus: () => void): boolean {
        if (!this.gnome_forest || win.handle.meta.minimized || !win.is_tilable(this.rules)) return false;

        const id = actor.connect('first-frame', () => {
            this.gnome_forest?.auto_tile(win, this.startup.starting);
            focus();
            actor.disconnect(id);
        });
        return true;
    }

    private on_tile_attach(window: ShatterWindow) {
        const w = this.windows.get(window.id);
        if (w && w.prev_rect === null) {
            w.prev_rect = w.handle.meta.get_frame_rect();
        }
    }

    private on_tile_detach(win: ShatterWindow) {
        if (!this.settings.get_untile_reset_windows()) return;
        const window = this.windows.get(win.id);
        if (window?.prev_rect) {
            this.gnome_windows.move_later(window, window.prev_rect);
            window.prev_rect = null;
        }
    }

    private create(): GnomeForest {
        return this.make_gnome_forest(
            new Forest(this.tree_env)
                .connect_on_attach(window => this.on_tile_attach(window))
                .connect_on_detach(window => this.on_tile_detach(window)),
        );
    }

    restore() {
        if (this.settings.get_tile_by_default() && !this.gnome_forest) this.gnome_forest = this.create();
    }

    toggle() {
        if (this.settings.get_tile_by_default()) {
            this.off();
        } else {
            this.on();
        }
    }

    off() {
        this.settings.set_edge_tiling(true);

        if (!this.gnome_forest) return;

        this.gnome_forest.destroy();
        this.gnome_forest = null;
        this.settings.set_tile_by_default(false);

        if (this.settings.get_active_hint()) this.gnome_windows.show_border_on_focused();
    }

    on() {
        this.settings.set_edge_tiling(false);

        const original = this.desktop.active_workspace();

        const gnome_forest = this.create();
        this.gnome_forest = gnome_forest;
        this.settings.set_tile_by_default(true);

        for (const window of this.windows.to_auto_tile(this.rules)) {
            if (window.handle.meta.get_compositor_private<Meta.WindowActor | null>()) {
                gnome_forest.auto_tile(window, true);
            }
        }

        this.main_loop.later(() => this.desktop.switch_to(original));
    }
}
