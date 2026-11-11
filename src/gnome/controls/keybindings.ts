import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { wm } from 'resource:///org/gnome/shell/ui/main.js';

import type { MainLoop } from '../common/main_loop.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeTilingMode } from '../tiler/gnome_tiling_mode.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GnomeFocus } from '../windows/gnome_focus.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';

import { Direction } from '../../core/tree/placement.js';

/**
 * The extension's keys, and what they do: the global ones, and those for the focused window, which
 * give way to the tiling mode's own keys while it's on
 */
export class Keybindings {
    global;
    window_focus;

    constructor(
        private readonly settings: ExtensionSettings,
        main_loop: MainLoop,
        gnome_windows: GnomeWindows,
        gnome_auto_tiling: GnomeAutoTiling,
        gnome_focus: GnomeFocus,
        gnome_tiling_mode: GnomeTilingMode,
    ) {
        this.global = {
            'tile-enter': () => gnome_tiling_mode.enter(),
        };

        this.window_focus = {
            'focus-left': () => gnome_focus.focus(Direction.Left),

            'focus-down': () => gnome_focus.focus(Direction.Down),

            'focus-up': () => gnome_focus.focus(Direction.Up),

            'focus-right': () => gnome_focus.focus(Direction.Right),

            'tile-orientation': () => {
                const win = gnome_windows.get_focused_window();
                if (win && gnome_auto_tiling.gnome_forest) {
                    gnome_auto_tiling.gnome_forest.toggle_orientation(win);
                    main_loop.later(() => win.handle.request_activate(true));
                }
            },

            'toggle-floating': () => gnome_auto_tiling.gnome_forest?.toggle_floating(),

            'toggle-tiling': () => gnome_auto_tiling.toggle(),

            'toggle-stacking-global': () => gnome_auto_tiling.gnome_forest?.toggle_stacking(),

            'tile-move-left-global': () =>
                gnome_tiling_mode.move_toward(Direction.Left, gnome_windows.get_focused_window()?.entity),

            'tile-move-down-global': () =>
                gnome_tiling_mode.move_toward(Direction.Down, gnome_windows.get_focused_window()?.entity),

            'tile-move-up-global': () =>
                gnome_tiling_mode.move_toward(Direction.Up, gnome_windows.get_focused_window()?.entity),

            'tile-move-right-global': () =>
                gnome_tiling_mode.move_toward(Direction.Right, gnome_windows.get_focused_window()?.entity),
        };

        gnome_tiling_mode.events.on('entered', () => {
            this.disable(this.window_focus).enable(gnome_tiling_mode.mode_bindings);
        });
        gnome_tiling_mode.events.on('exited', () => {
            this.disable(gnome_tiling_mode.mode_bindings).enable(this.window_focus);
        });
    }

    enable(keybindings: Record<string, Meta.KeyHandlerFunc>) {
        for (const name in keybindings) {
            wm.addKeybinding(
                name,
                this.settings.ext,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL,
                keybindings[name]!,
            );
        }

        return this;
    }

    disable(keybindings: Record<string, Meta.KeyHandlerFunc>) {
        for (const name in keybindings) {
            wm.removeKeybinding(name);
        }

        return this;
    }
}
