import type Meta from 'gi://Meta';

import type { Ext } from '../extension.js';
import type { ExtensionSettings } from '../settings.js';
import type { Stack } from '../stack.js';

import { Forest } from '../core/forest.js';
import { GnomeForest } from './gnome_forest.js';

/**
 * Switches auto-tiling on and off: it builds the auto-tiler over a new forest and tiles the windows
 * that may be tiled, or takes it down, and keeps the setting and GNOME's edge tiling in step.
 */
export class GnomeAutoTiling {
    /** The auto-tiler, while auto-tiling is on */
    gnome_forest: GnomeForest | null = null;

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly ext: Ext,
    ) {}

    /** An auto-tiler over a new, empty forest */
    private create(): GnomeForest {
        const { ext } = this;
        return new GnomeForest(
            ext,
            new Forest<Stack>(ext.tree_env)
                .connect_on_attach(ext.gnome_windows.on_tile_attach.bind(ext.gnome_windows))
                .connect_on_detach(ext.gnome_windows.on_tile_detach.bind(ext.gnome_windows)),
        );
    }

    /** Builds the auto-tiler, if the settings say auto-tiling is on, as the extension starts */
    restore() {
        if (this.settings.get_tile_by_default() && !this.gnome_forest) this.gnome_forest = this.create();
    }

    /** Switches auto-tiling off if it's on, and on if it's off */
    toggle() {
        if (this.settings.get_tile_by_default()) {
            this.off();
        } else {
            this.on();
        }
    }

    /** Switches auto-tiling off, giving the windows back to GNOME's edge tiling */
    off() {
        const { ext, settings } = this;
        settings.set_edge_tiling(true);

        if (this.gnome_forest) {
            this.gnome_forest.destroy();
            this.gnome_forest = null;
            settings.set_tile_by_default(false);

            if (settings.get_active_hint()) {
                ext.gnome_windows.show_border_on_focused();
            }
        }
    }

    /**
     * Switches auto-tiling on, and tiles the windows that {@link Windows.to_auto_tile} gives, that
     * are shown, and then goes back to the workspace the user was on
     */
    on() {
        const { ext, settings } = this;
        settings.set_edge_tiling(false);

        const original = ext.desktop.active_workspace();

        const gnome_forest = this.create();
        this.gnome_forest = gnome_forest;

        settings.set_tile_by_default(true);

        for (const window of ext.windows.to_auto_tile(ext.rules)) {
            if (window.handle.meta.get_compositor_private<Meta.WindowActor | null>()) {
                gnome_forest.auto_tile(window, true);
            }
        }

        ext.main_loop.later(() => ext.desktop.switch_to(original));
    }
}
