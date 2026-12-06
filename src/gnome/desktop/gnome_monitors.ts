import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ScreenShield } from 'resource:///org/gnome/shell/ui/screenShield.js';

import type { Migration, MonitorInfo } from '../../core/desktop/monitor_changes.js';
import type { Monitors } from '../../core/desktop/monitors.js';
import type { Fork } from '../../core/tree/fork.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { ShellSignals } from '../common/shell_signals.js';
import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GnomeLayout } from '../tree/gnome_layout.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { MutterDesktop } from './mutter_desktop.js';

import { placement } from '../../core/desktop/desktop.js';
import { Migrations } from '../../core/desktop/migrations.js';
import { monitors_have_areas, work_area_known } from '../../core/desktop/monitors.js';
import * as exec from '../common/executor.js';
import * as lib from '../common/lib.js';

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

type TreeMigration = Migration<Fork, MonitorID, Mtk.Rectangle>;

export class GnomeMonitors {
    private retry: SignalID | null = null;

    private migration: SignalID | null = null;

    private skipping: boolean = false;

    private unlock: ScreenShield['deactivate'] | null = null;

    constructor(
        private readonly settings: ExtensionSettings,
        private readonly main_loop: MainLoop,
        private readonly signals: ShellSignals,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<GShatterWindow>,
        private readonly gnome_layout: GnomeLayout,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
        private readonly monitors: Monitors<MonitorID, Mtk.Rectangle>,
    ) {}

    attach() {
        const unlock = ScreenShield.prototype['deactivate'];
        this.unlock = unlock;
        ScreenShield.prototype['deactivate'] = (animate: boolean) => {
            unlock.apply(Main.screenShield, [animate]);
            this.update();
        };

        const display = global.display;
        const layout = Main.layoutManager;

        this.signals.connect(display, () => display.connect('workareas-changed', () => this.update()));
        this.signals.connect(this.settings.mutter, mutter =>
            mutter.connect('changed::workspaces-only-on-primary', () => this.main_loop.later(() => this.update())),
        );
        this.signals.connect(layout, () =>
            // @ts-expect-error GObject.Object.connect types are borked
            layout.connect('monitors-changed', () => this.main_loop.later(() => this.update())),
        );
    }

    skip_next_update() {
        this.skipping = true;
    }

    update() {
        if (!this.gnome_auto_tiling.gnome_forest || sessionMode.isLocked) return;

        if (this.skipping) {
            this.skipping = false;
            return;
        }

        if (Main.layoutManager.monitors.length === 0) return;

        const primary = lib.monitorID(global.display.get_primary_monitor());

        if (!this.ready(primary)) {
            if (this.migration !== null) return;
            this.stop_retry();

            this.retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                this.main_loop.later(() => this.update());

                this.retry = null;
                return GLib.SOURCE_REMOVE;
            });

            return;
        }

        const monitors = new Map<MonitorID, MonitorInfo<Mtk.Rectangle>>();
        for (const mon of Main.layoutManager.monitors) {
            const monitor = lib.monitorID(mon.index);
            const area = new Mtk.Rectangle({ x: mon.x, y: mon.y, width: mon.width, height: mon.height });
            monitors.set(monitor, { area, ws: this.desktop.work_area(monitor) });
        }

        const update = this.monitors.update(primary, monitors, () => this.placements());
        if (update.kind === 'retile') {
            this.retile();
            return;
        }

        this.cancel();

        this.migration = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            this.migration = null;
            this.migrate(update.changes);
            return GLib.SOURCE_REMOVE;
        });
    }

    retile() {
        if (!this.gnome_auto_tiling.gnome_forest) return;

        const forest = this.gnome_auto_tiling.gnome_forest.forest;
        for (const { root: fork } of forest.trees) {
            this.gnome_layout.fit(forest, fork);
        }
    }

    detach() {
        if (this.unlock) ScreenShield.prototype['deactivate'] = this.unlock;
        this.unlock = null;
    }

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

    private ready(primary: MonitorID): boolean {
        const display = global.display;
        const areas = Array.from({ length: display.get_n_monitors() }, (_, i) => display.get_monitor_geometry(i));

        return (
            monitors_have_areas(areas)
            && work_area_known(display.get_monitor_geometry(primary), this.desktop.work_area(primary))
        );
    }

    private *placements(): Generator<[MonitorID, MonitorID]> {
        for (const w of this.windows.values()) {
            if (!w.handle.actor_exists() || !this.gnome_auto_tiling.gnome_forest?.forest.is_tiled(w.handle)) continue;

            yield [
                placement(this.gnome_auto_tiling.gnome_forest?.forest.fork_of(w.handle) ?? null, w.handle)[0],
                w.handle.monitor_id(),
            ];
        }
    }

    private migrate(changes: Map<MonitorID, MonitorID>) {
        if (!this.gnome_auto_tiling.gnome_forest) return;

        const forest = this.gnome_auto_tiling.gnome_forest.forest;
        const plan = this.monitors.plan(
            Array.from(forest.trees, tree => tree.root),
            changes,
        );
        if (!plan.length) return;

        const migrations = new Migrations(forest, plan, changes);

        new exec.OnceExecutor<TreeMigration, TreeMigration[]>(plan).start(
            500,
            step => {
                this.gnome_layout.migrate(forest, migrations, step);
                return true;
            },
            () => this.retile(),
        );
    }
}
