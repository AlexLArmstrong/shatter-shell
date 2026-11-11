import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { wm } from 'resource:///org/gnome/shell/ui/main.js';

import type { Ext } from './extension.js';

import { Direction } from './core/placement.js';

export class Keybindings {
    global;
    window_focus;

    private ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
        this.global = {
            'tile-enter': () => ext.tiler.enter(ext),
        };

        this.window_focus = {
            'focus-left': () => ext.gnome_focus.focus(Direction.Left),

            'focus-down': () => ext.gnome_focus.focus(Direction.Down),

            'focus-up': () => ext.gnome_focus.focus(Direction.Up),

            'focus-right': () => ext.gnome_focus.focus(Direction.Right),

            'tile-orientation': () => {
                const win = ext.gnome_windows.get_focused_window();
                if (win && ext.auto_tiler) {
                    ext.auto_tiler.toggle_orientation(ext, win);
                    ext.register_fn(() => win.handle.request_activate(true));
                }
            },

            'toggle-floating': () => ext.auto_tiler?.toggle_floating(ext),

            'toggle-tiling': () => ext.gnome_auto_tiling.toggle(),

            'toggle-stacking-global': () => ext.auto_tiler?.toggle_stacking(ext),

            'tile-move-left-global': () => ext.tiler.move_left(ext, ext.gnome_windows.get_focused_window()?.entity),

            'tile-move-down-global': () => ext.tiler.move_down(ext, ext.gnome_windows.get_focused_window()?.entity),

            'tile-move-up-global': () => ext.tiler.move_up(ext, ext.gnome_windows.get_focused_window()?.entity),

            'tile-move-right-global': () => ext.tiler.move_right(ext, ext.gnome_windows.get_focused_window()?.entity),
        };
    }

    enable(keybindings: Record<string, Meta.KeyHandlerFunc>) {
        for (const name in keybindings) {
            wm.addKeybinding(
                name,
                this.ext.settings.ext,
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
