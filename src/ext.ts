import type { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Parts } from './build_parts.js';

import { extension_path } from './gnome/common/paths.js';
import { Indicator } from './gnome/controls/panel_settings.js';

const { layoutManager, overview, panel, screenShield } = Main;
const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

export class Ext {
    private was_locked = false;

    private indicator: Indicator | null = null;

    constructor(private readonly parts: Parts) {
        parts.main_loop.later(() => {
            if (parts.gnome_auto_tiling.gnome_forest) parts.gnome_grid.snap_all();
        });
    }

    enable(extension: Extension) {
        const { parts } = this;

        parts.gnome_theme.reload();
        parts.main_loop.later(() => parts.gnome_theme.load());

        if (this.was_locked) {
            this.was_locked = false;
            return;
        }

        this.attach();

        layoutManager.addChrome(parts.overlay.actor);

        if (!this.indicator) {
            this.indicator = new Indicator(
                parts.settings,
                parts.main_loop,
                parts.gnome_exceptions,
                parts.gnome_auto_tiling,
                extension,
            );
            panel.addToStatusArea('shatter-shell', this.indicator.button);
        }

        parts.keybindings.enable(parts.keybindings.global).enable(parts.keybindings.window_focus);
        if (parts.settings.get_need_overrides_setup()) {
            const path = extension_path() + '/apps/shortcuts_dialog/main.js';
            GLib.spawn_command_line_async(`gjs --module "${path}" -- --need-overrides-setup`);
        }

        if (parts.settings.get_tile_by_default()) {
            parts.gnome_auto_tiling.on();
        }
    }

    disable(): boolean {
        const { parts } = this;

        if (sessionMode.isLocked) {
            this.was_locked = true;
            return false;
        }

        this.detach();
        parts.gnome_tiling_mode.exit_modes();
        parts.gnome_windows.hide_all_borders();

        layoutManager.removeChrome(parts.overlay.actor);

        parts.keybindings.disable(parts.keybindings.global).disable(parts.keybindings.window_focus);

        if (parts.gnome_auto_tiling.gnome_forest) {
            parts.gnome_auto_tiling.gnome_forest.destroy();
            parts.gnome_auto_tiling.gnome_forest = null;
        }

        this.indicator?.destroy();
        this.indicator = null;

        return true;
    }

    private on_overview_shown() {
        this.parts.gnome_tiling_mode.exit_modes();
        this.parts.gnome_grab.cancel();
    }

    private attach() {
        this.parts.gnome_theme.attach();

        this.parts.gnome_tiling_mode.queue.start(100, movement => {
            movement();
            return true;
        });

        this.parts.gnome_monitors.attach();

        this.parts.signals.connect(sessionMode, () =>
            sessionMode.connect('updated', () => {
                if (this.indicator) {
                    this.indicator.button.visible = !sessionMode.isLocked;
                }

                if (sessionMode.isLocked) {
                    this.parts.gnome_tiling_mode.exit_modes();
                }
            }),
        );

        this.parts.signals.connect(overview, () =>
            overview.connect('showing', () => {
                this.parts.main_loop.later(() => this.on_overview_shown());
            }),
        );

        this.parts.signals.connect(overview, () =>
            overview.connect('hiding', () => {
                const window = this.parts.gnome_windows.get_focused_window();
                if (window) {
                    this.parts.gnome_windows.on_focused(window);
                }
            }),
        );

        this.parts.main_loop.later(() => {
            if (screenShield?.locked) this.parts.gnome_monitors.update();

            this.parts.gnome_windows.attach_focus();

            const window = this.parts.gnome_windows.get_focused_window();
            if (window) {
                this.parts.gnome_windows.on_focused(window);
            }

            return false;
        });

        this.parts.gnome_grab.attach();
        this.parts.gnome_windows.attach();

        this.parts.gnome_workspaces.attach();

        this.parts.gnome_sizes.attach();

        this.parts.gnome_auto_tiling.restore();

        if (this.parts.startup.starting) {
            for (const window of this.parts.gnome_windows.tab_list(Meta.TabList.NORMAL, null)) {
                this.parts.gnome_windows.add_later(window.handle.meta);
            }

            this.parts.main_loop.later(() => this.parts.startup.finish());
        } else {
            this.parts.gnome_windows.reconnect_each_windows_signals();
        }
    }

    private detach() {
        this.parts.signals.disconnect_all();

        this.parts.gnome_windows.detach();

        this.parts.main_loop.stop();
        this.parts.gnome_workspaces.cancel();

        this.parts.gnome_grab.cancel();

        this.parts.gnome_monitors.cancel();
        this.parts.gnome_monitors.detach();

        this.parts.gnome_tiling_mode.queue.stop();
    }
}
