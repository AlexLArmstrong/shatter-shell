import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';

import type { Startup } from '../../core/common/startup.js';
import type { Window } from '../../core/windows/window.js';
import type { TilingRules } from '../../core/windows/window.js';
import type { Windows } from '../../core/windows/windows.js';
import type { MainLoop } from '../common/main_loop.js';
import type { GnomeAutoTiling } from '../tree/gnome_auto_tiling.js';
import type { GShatterWindow } from '../windows/g_shatter_window.js';
import type { GnomeWindows } from '../windows/gnome_windows.js';
import type { Config } from './config.js';

import { Log } from '../common/log.js';
import { extension_path } from '../common/paths.js';
import * as utils from '../common/utils.js';
import * as add_exception from './dialog_add_exception.js';

/**
 * The GNOME side of the floating exceptions: it opens their dialog, lets the user pick a window in
 * the overview to add one for, and applies the exceptions to the windows when they change.
 */
export class GnomeExceptions {
    /** Whether the user is picking a window in the overview to add an exception for */
    picking: boolean = false;

    constructor(
        private readonly conf: Config,
        private readonly rules: TilingRules,
        private readonly main_loop: MainLoop,
        private readonly windows: Windows<GShatterWindow>,
        private readonly startup: Startup,
        private readonly gnome_windows: GnomeWindows,
        private readonly gnome_auto_tiling: GnomeAutoTiling,
    ) {}

    /** Adds an exception for the window that the user picked, once it's focused */
    listen() {
        this.gnome_windows.events.on('focused', window => {
            if (this.picking) this.add(window);
        });
    }

    /** Opens the dialog that lists the exceptions, in a process of its own */
    open() {
        const path = extension_path() + '/apps/floating_exceptions/main.js';

        const event_handler = (event: string): boolean => {
            switch (event) {
                case 'MODIFIED':
                    this.main_loop.later(() => void this.reload());
                    break;
                case 'SELECT':
                    this.main_loop.later(() => this.pick());
                    return false;
            }

            return true;
        };

        const ipc = utils.async_process_ipc(['gjs', '--module', path]);
        if (!ipc) return;

        const decoder = new TextDecoder('utf-8');

        const generator: Gio.AsyncReadyCallback<Gio.DataInputStream> = (stdout, res) => {
            try {
                const [bytes] = stdout!.read_line_finish(res);
                if (bytes) {
                    if (event_handler(decoder.decode(bytes).trim())) {
                        ipc.stdout.read_line_async(0, ipc.cancellable, generator);
                    }
                }
            } catch (why) {
                Log.error(`failed to read response from floating exceptions dialog: ${why}`);
            }
        };

        ipc.stdout.read_line_async(0, ipc.cancellable, generator);
    }

    /** Shows the overview, for the user to pick the window to add an exception for */
    private pick() {
        const source = GLib.timeout_add(GLib.PRIORITY_LOW, 100, () => {
            this.picking = true;
            Main.overview.show(ControlsState.WINDOW_PICKER);

            this.main_loop.timeouts.delete(source);
            return GLib.SOURCE_REMOVE;
        });
        this.main_loop.timeouts.add(source);
    }

    /** Asks whether to add an exception for the picked window's app, or for only that window */
    add(win: Window<GShatterWindow>) {
        this.picking = false;

        const dialog = new add_exception.AddExceptionDialog(
            // Cancel
            () => this.open(),
            // this_app
            () => {
                const app = win.app_class();
                if (app !== null) this.conf.add_app_exception(app);
                this.open();
            },
            // current-window
            () => {
                const wm_class = win.handle.wm_class();
                if (wm_class !== null) this.conf.add_window_exception(wm_class, win.handle.title());
                this.open();
            },
            // Reload the tiling config on dialog close
            () => void this.reload(),
        );
        dialog.open();
    }

    /** Reads the exceptions again, and tiles and untiles the windows as they say now */
    private async reload() {
        await this.conf.reload();

        const gnome_forest = this.gnome_auto_tiling.gnome_forest;
        if (!gnome_forest) return;

        for (const [window, change] of this.windows.rule_changes(this.rules, id => gnome_forest.forest.is_tiled(id))) {
            if (change === 'tile') {
                gnome_forest.auto_tile(window, this.startup.starting);
            } else {
                gnome_forest.detach_window(window.handle);
            }
        }
    }
}
