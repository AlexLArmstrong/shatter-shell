import type Meta from 'gi://Meta';

import type { Entity } from '../ecs.js';
import type { Ext } from '../extension.js';
import type { ExtensionSettings } from '../settings.js';

import { Forest } from '../forest.js';
import { GnomeForest } from './gnome_forest.js';

/** Switches auto-tiling on and off, keeping the setting and GNOME's edge tiling in step */
export class GnomeAutoTiling {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly ext: Ext,
    ) {}

    /** An auto-tiler over a new, empty forest */
    private create(): GnomeForest {
        const { ext } = this;
        return new GnomeForest(
            ext,
            new Forest()
                .connect_on_attach(ext.on_tile_attach.bind(ext))
                .connect_on_detach(ext.on_tile_detach.bind(ext)),
            ext.register_storage<Entity>(),
        );
    }

    /** Turns auto-tiling back on at startup if the setting says so */
    restore() {
        if (this.settings.get_tile_by_default()) this.on();
    }

    /** Switches auto-tiling off if it's on, and on if it's off */
    toggle() {
        if (this.settings.get_tile_by_default()) {
            this.off();
        } else {
            this.on();
        }
    }

    /**
     * Switches auto-tiling off and re-enables GNOME's edge tiling.
     *
     * @param persist - Whether to set tile-by-default in settings
     */
    off({ persist }: { persist: boolean } = { persist: true }) {
        const { ext, settings } = this;

        settings.set_edge_tiling(true);

        if (ext.gnome_forest) {
            ext.unregister_storage(ext.gnome_forest.attached);
            ext.gnome_forest.destroy();
            ext.gnome_forest = null;
        }

        if (persist) settings.set_tile_by_default(false);

        if (settings.get_active_hint()) {
            ext.show_border_on_focused();
        }
    }

    /** Switches auto-tiling on and tiles the open windows */
    on() {
        this.start();
        this.tile_open_windows();
    }

    /** Switches auto-tiling on with no window tiled yet */
    start(): GnomeForest {
        const { ext, settings } = this;
        settings.set_edge_tiling(false);

        const gnome_forest = this.create();
        ext.gnome_forest = gnome_forest;

        settings.set_tile_by_default(true);
        return gnome_forest;
    }

    /** Tiles the open windows that aren't tiled yet */
    tile_open_windows() {
        const { ext } = this;
        const gnome_forest = ext.gnome_forest;
        if (!gnome_forest) return;

        const original_workspace = ext.active_workspace();

        for (const window of ext.windows.values()) {
            if (gnome_forest.attached.contains(window.entity)) continue;
            if (!window.is_tilable()) continue;
            if (!window.meta.get_compositor_private<Meta.WindowActor | null>()) continue;
            if (window.meta.minimized) continue;

            gnome_forest.auto_tile(window, true);
        }

        ext.register_fn(() => ext.switch_to_workspace(original_workspace));
    }
}
