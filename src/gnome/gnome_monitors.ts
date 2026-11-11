import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ScreenShield } from 'resource:///org/gnome/shell/ui/screenShield.js';

import type { Fork } from '../core/fork.js';
import type { Migration, MonitorInfo } from '../core/monitor_changes.js';
import type { Monitors } from '../core/monitors.js';
import type { Signals } from '../core/signals.js';
import type { Ext } from '../extension.js';

import { placement } from '../core/desktop.js';
import { Migrations } from '../core/migrations.js';
import { monitors_have_areas, work_area_known } from '../core/monitors.js';
import * as exec from '../executor.js';
import * as lib from '../lib.js';

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

type TreeMigration = Migration<Fork, MonitorID, Mtk.Rectangle>;

/**
 * The GNOME side of the monitors: it reads them from mutter when they or their work areas change, and
 * fits the trees to them, or moves the trees of monitors that were removed or added, at the pace
 * that mutter needs.
 */
export class GnomeMonitors {
    /** The next try at an update, while mutter is still setting the monitors up */
    private retry: SignalID | null = null;

    /** The pending move of trees to other monitors, which waits in case a monitor only dropped out briefly */
    private migration: SignalID | null = null;

    /** Whether to skip the next update, which adding a workspace sets off */
    private skipping: boolean = false;

    /** GNOME's own way to unlock the screen, which {@link attach} wraps, to put back on {@link detach} */
    private unlock: ScreenShield['deactivate'] | null = null;

    constructor(
        private readonly ext: Ext,
        private readonly monitors: Monitors<MonitorID, Mtk.Rectangle>,
    ) {}

    /**
     * Connects to mutter's signals about the monitors and their work areas, and updates the trees
     * when the screen is unlocked, as the monitors may have changed while it was locked
     */
    attach(signals: Signals<GObject.Object | Misc.signals.EventEmitter>) {
        const { ext } = this;

        const unlock = ScreenShield.prototype['deactivate'];
        this.unlock = unlock;
        ScreenShield.prototype['deactivate'] = (animate: boolean) => {
            unlock.apply(Main.screenShield, [animate]);
            this.update();
        };

        const display = global.display;
        const layout = Main.layoutManager;

        signals.connect(display, () => display.connect('workareas-changed', () => this.update()));
        signals.connect(ext.settings.mutter, mutter =>
            mutter.connect('changed::workspaces-only-on-primary', () => ext.main_loop.later(() => this.update())),
        );
        signals.connect(layout, () =>
            // @ts-expect-error GObject.Object.connect types are borked
            layout.connect('monitors-changed', () => ext.main_loop.later(() => this.update())),
        );
    }

    /** Skips the next update, which adding a workspace sets off */
    skip_next_update() {
        this.skipping = true;
    }

    /** Brings the trees up to date with the monitors as mutter has them now */
    update() {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest || sessionMode.isLocked) return;

        if (this.skipping) {
            this.skipping = false;
            return;
        }

        // Ignore the update if there are no monitors to assign to
        if (Main.layoutManager.monitors.length === 0) return;

        const primary = lib.monitorID(global.display.get_primary_monitor());

        if (!this.ready(primary)) {
            if (this.migration !== null) return;
            this.stop_retry();

            this.retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                ext.main_loop.later(() => this.update());

                this.retry = null;
                return GLib.SOURCE_REMOVE;
            });

            return;
        }

        const monitors = new Map<MonitorID, MonitorInfo<Mtk.Rectangle>>();
        for (const mon of Main.layoutManager.monitors) {
            const monitor = lib.monitorID(mon.index);
            const area = new Mtk.Rectangle({ x: mon.x, y: mon.y, width: mon.width, height: mon.height });
            monitors.set(monitor, { area, ws: ext.desktop.work_area(monitor) });
        }

        const update = this.monitors.update(primary, monitors, () => this.placements());
        if (update.kind === 'retile') {
            this.retile();
            return;
        }

        this.cancel();

        // Delay actions in case of temporary connection loss
        this.migration = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            this.migration = null;
            this.migrate(update.changes);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Fits every tree to its monitor's work area again */
    retile() {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest) return;

        const forest = ext.gnome_auto_tiling.gnome_forest.forest;
        for (const fork of forest.toplevels()) {
            ext.gnome_layout.fit(forest, fork);
        }
    }

    /** Puts GNOME's own way to unlock the screen back */
    detach() {
        if (this.unlock) ScreenShield.prototype['deactivate'] = this.unlock;
        this.unlock = null;
    }

    /** Stops the pending updates */
    cancel() {
        if (this.migration !== null) {
            GLib.source_remove(this.migration);
            this.migration = null;
        }

        this.stop_retry();
    }

    private stop_retry() {
        if (this.retry !== null) {
            GLib.source_remove(this.retry);
            this.retry = null;
        }
    }

    /** Whether mutter has set up the monitors, including the primary one's work area */
    private ready(primary: MonitorID): boolean {
        const display = global.display;
        const areas = Array.from({ length: display.get_n_monitors() }, (_, i) => display.get_monitor_geometry(i));

        return (
            monitors_have_areas(areas)
            && work_area_known(display.get_monitor_geometry(primary), this.ext.desktop.work_area(primary))
        );
    }

    /** Each tiled window's monitor before, which is its tree's, and now */
    private *placements(): Generator<[MonitorID, MonitorID]> {
        const { ext } = this;
        for (const [entity, w] of ext.windows.entries()) {
            if (!w.handle.actor_exists() || !ext.gnome_auto_tiling.gnome_forest?.forest.is_tiled(entity)) continue;

            yield [
                placement(ext.gnome_auto_tiling.gnome_forest?.forest.fork_of(w.entity) ?? null, w.handle)[0],
                w.handle.monitor_id(),
            ];
        }
    }

    /** Moves the trees of the monitors that changed, as `changes` says, one every 500 ms */
    private migrate(changes: Map<MonitorID, MonitorID>) {
        const { ext } = this;
        if (!ext.gnome_auto_tiling.gnome_forest) return;

        const forest = ext.gnome_auto_tiling.gnome_forest.forest;
        const plan = this.monitors.plan(Array.from(forest.toplevels()), changes);
        if (!plan.length) return;

        const migrations = new Migrations(forest, plan, changes);

        new exec.OnceExecutor<TreeMigration, TreeMigration[]>(plan).start(
            500,
            step => {
                ext.gnome_layout.migrate(forest, migrations, step);
                return true;
            },
            () => this.retile(),
        );
    }
}
