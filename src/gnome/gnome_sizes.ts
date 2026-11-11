import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import Gio from 'gi://Gio';
import St from 'gi://St';

import type { Signals } from '../core/signals.js';
import type { Ext } from '../extension.js';

/**
 * The GNOME side of the layout's sizes: it reads the gaps from the settings, and the scale factor
 * from the theme, whenever they change. It puts them in {@link LayoutSizes}, and lays out the trees
 * again, or snaps the windows to the grid again when nothing is tiled.
 */
export class GnomeSizes {
    constructor(private readonly ext: Ext) {}

    /** Reads the sizes from the settings, as the extension starts */
    load() {
        const { ext } = this;
        ext.sizes.set_gap_inner(ext.settings.get_gap_inner());
        ext.sizes.set_gap_outer(ext.settings.get_gap_outer());
        ext.sizes.set_column_size(ext.settings.get_column_size());
        ext.sizes.set_row_size(ext.settings.get_row_size());
    }

    /** Connects to the settings and to the scale factor */
    attach(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        const settings = this.ext.settings.ext;
        const on = (key: string, react: () => void) =>
            signals.connect(settings, s => s.connect(`changed::${key}`, react));

        on('gap-inner', () => this.on_gap_inner());
        on('gap-outer', () => this.on_gap_outer());
        on('smart-gaps', () => this.on_smart_gaps());

        signals.connect(St.ThemeContext.get_for_stage(global.stage), theme =>
            theme.connect('notify::scale-factor', () => this.on_scale()),
        );
    }

    private on_gap_inner() {
        const { ext } = this;
        if (ext.sizes.set_gap_inner(ext.settings.get_gap_inner()) === 0) return;

        this.retile();
        Gio.Settings.sync();
    }

    private on_gap_outer() {
        const { ext } = this;
        const change = ext.sizes.set_gap_outer(ext.settings.get_gap_outer());
        if (change === 0) return;

        this.move_in(change);
        Gio.Settings.sync();
    }

    private on_smart_gaps() {
        const { ext } = this;
        if (ext.gnome_auto_tiling.gnome_forest) {
            const forest = ext.gnome_auto_tiling.gnome_forest.forest;
            for (const fork of Array.from(forest.lone_trees())) {
                ext.gnome_layout.fit(forest, fork);
            }
        }

        ext.gnome_windows.show_border_on_focused();
    }

    private on_scale() {
        const change = this.ext.sizes.set_scale(St.ThemeContext.get_for_stage(global.stage).scale_factor);

        // Both retile, with the new inner gap too
        if (change !== 0) {
            this.move_in(change);
        } else {
            this.retile();
        }
    }

    /** Lays out every tree again where it is */
    private retile() {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest) {
            this.snap_again();
            return;
        }

        for (const fork of ext.gnome_auto_tiling.gnome_forest.forest.toplevels())
            ext.gnome_auto_tiling.gnome_forest.tile(fork, fork.area);
    }

    /** Moves every tree `change` pixels further in from its monitor's edges, and lays it out again */
    private move_in(change: number) {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest) {
            this.snap_again();
            return;
        }

        ext.gnome_auto_tiling.gnome_forest.forest.move_in(change);
        this.retile();
    }

    /** Snaps the windows that are snapped to the grid to it again */
    private snap_again() {
        const { ext } = this;
        for (const entity of ext.gnome_tiling_mode.snapped) {
            const window = ext.windows.get(entity);
            if (window) ext.gnome_tiling_mode.snap(window);
        }
    }
}
