import Gio from 'gi://Gio';
import St from 'gi://St';

import type { LayoutSizes } from '../../core/geometry/layout_sizes.js';
import type { Windows } from '../../core/windows/windows.js';
import type { ShellSignals } from '../common/shell_signals.js';
import type { GnomeGrid } from '../tiler/gnome_grid.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GnomeLayout } from '../tree/gnome_layout.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { ExtensionSettings } from './settings.js';

import * as Trees from '../../core/tree/trees.js';

/**
 * The GNOME side of the layout's sizes: it reads the gaps from the settings, and the scale factor
 * from the theme, whenever they change. It puts them in {@link LayoutSizes}, and lays out the trees
 * again, or snaps the windows to the grid again when nothing is tiled.
 */
export class GnomeSizes {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly signals: ShellSignals,
        private readonly windows: Windows<GShatterWindow>,
        private readonly sizes: LayoutSizes,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_layout: GnomeLayout,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
        private readonly gnome_grid: GnomeGrid,
    ) {}

    /** Reads the sizes from the settings, as the extension starts */
    load() {
        this.sizes.set_gap_inner(this.settings.get_gap_inner());
        this.sizes.set_gap_outer(this.settings.get_gap_outer());
        this.sizes.set_column_size(this.settings.get_column_size());
        this.sizes.set_row_size(this.settings.get_row_size());
    }

    attach() {
        const settings = this.settings.ext;
        const on = (key: string, react: () => void) =>
            this.signals.connect(settings, s => s.connect(`changed::${key}`, react));

        on('gap-inner', () => this.on_gap_inner());
        on('gap-outer', () => this.on_gap_outer());
        on('smart-gaps', () => this.on_smart_gaps());

        this.signals.connect(St.ThemeContext.get_for_stage(global.stage), theme =>
            theme.connect('notify::scale-factor', () => this.on_scale()),
        );
    }

    private on_gap_inner() {
        if (this.sizes.set_gap_inner(this.settings.get_gap_inner()) === 0) return;

        this.retile();
        Gio.Settings.sync();
    }

    private on_gap_outer() {
        const change = this.sizes.set_gap_outer(this.settings.get_gap_outer());
        if (change === 0) return;

        this.move_in(change);
        Gio.Settings.sync();
    }

    private on_smart_gaps() {
        if (this.gnome_auto_tiling.gnome_forest) {
            const forest = this.gnome_auto_tiling.gnome_forest.forest;
            for (const fork of Array.from(Trees.lone_trees(forest))) {
                this.gnome_layout.fit(forest, fork);
            }
        }

        this.gnome_windows.show_border_on_focused();
    }

    private on_scale() {
        const change = this.sizes.set_scale(St.ThemeContext.get_for_stage(global.stage).scale_factor);

        // Both retile, with the new inner gap too
        if (change !== 0) {
            this.move_in(change);
        } else {
            this.retile();
        }
    }

    /** Lays out every tree again where it is */
    private retile() {
        if (!this.gnome_auto_tiling.gnome_forest) {
            this.snap_again();
            return;
        }

        for (const { root: fork } of this.gnome_auto_tiling.gnome_forest.forest.trees)
            this.gnome_auto_tiling.gnome_forest.tile(fork, fork.area);
    }

    /** Moves every tree `change` pixels further in from its monitor's edges, and lays it out again */
    private move_in(change: number) {
        if (!this.gnome_auto_tiling.gnome_forest) {
            this.snap_again();
            return;
        }

        Trees.move_in(this.gnome_auto_tiling.gnome_forest.forest, change);
        this.retile();
    }

    /** Snaps the windows that are snapped to the grid to it again */
    private snap_again() {
        for (const window_id of this.gnome_grid.snapped) {
            const window = this.windows.get(window_id);
            if (window) this.gnome_grid.snap(window);
        }
    }
}
