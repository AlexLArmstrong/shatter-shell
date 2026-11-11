import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { TreeEnv } from './core/forest.js';
import type { Indicator } from './panel_settings.js';

import * as Config from './config.js';
import { GnomeAutoTiling } from './gnome/gnome_auto_tiling.js';
import { GnomeExceptions } from './gnome/gnome_exceptions.js';
import { GnomeFocus } from './gnome/gnome_focus.js';
import { GnomeGrab } from './gnome/gnome_grab.js';
import { GnomeLayout } from './gnome/gnome_layout.js';
import { GnomeMonitors } from './gnome/gnome_monitors.js';
import { GnomeOverlay } from './gnome/gnome_overlay.js';
import { GnomeSizes } from './gnome/gnome_sizes.js';
import { GnomeTilingMode } from './gnome/gnome_tiling_mode.js';
import { GnomeWindows } from './gnome/gnome_windows.js';
import { GnomeWorkspaces } from './gnome/gnome_workspaces.js';
import { MainLoop } from './gnome/main_loop.js';
import { MutterDesktop } from './gnome/mutter_desktop.js';
import * as mutter from './gnome/mutter_window.js';
import { MutterWorkspaces } from './gnome/mutter_workspaces.js';
import * as Keybindings from './keybindings.js';
import * as Lib from './lib.js';
import * as PanelSettings from './panel_settings.js';
import * as Settings from './settings.js';
const { layoutManager, overview, panel, screenShield } = Main;
import type { Misc } from '@girs/gnome-shell';

import type { Rect } from './core/geom.js';
import type { TabBars } from './core/node.js';
import type { TilingRules } from './core/window.js';

import { FocusHistory } from './core/focus_history.js';
import { Grab } from './core/grab.js';
import { LayoutSizes } from './core/layout_sizes.js';
import { Monitors } from './core/monitors.js';
import { Signals } from './core/signals.js';
import { TilingMode } from './core/tiling_mode.js';
import { Windows } from './core/windows.js';
import { GnomeTheme } from './gnome/gnome_theme.js';
import { Log } from './log.js';
import { get_current_path } from './paths.js';
const { monitorID } = Lib;

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

export class Ext {
    extension: ShatterShellExtension | null;

    /** Runs callbacks from the main loop once it's idle, in order */
    readonly main_loop = new MainLoop();

    /** Mechanism for managing keybindings */
    keybindings: Keybindings.Keybindings = new Keybindings.Keybindings(this);

    /** Manage interactions with GSettings */
    settings: Settings.ExtensionSettings = new Settings.ExtensionSettings();

    // Widgets

    /** Shows where a window goes, as it's grabbed or tiled by keyboard */
    readonly overlay = new GnomeOverlay();

    // State

    /** Animate window movements */
    animate_windows: boolean = true;

    readonly conf: Config.Config;

    /** Loads the extension's stylesheet that goes with GNOME's color scheme */
    readonly gnome_theme = new GnomeTheme(this.settings, func => this.main_loop.later(func));

    /** The sizes in pixels that the layout uses: the gaps, the snap-to-grid cells, and the scale factor */
    readonly sizes = new LayoutSizes(St.ThemeContext.get_for_stage(global.stage).scale_factor);

    /** Opens the floating exceptions, and applies them to the windows */
    readonly gnome_exceptions: GnomeExceptions;
    /** Where the user is, and what the monitors leave for windows */
    readonly desktop = new MutterDesktop();

    /** The window that the keyboard's tiling mode tiles, if it's on */
    readonly tiling_mode = new TilingMode();

    /** The window that the user is grabbing, if any */
    readonly grab = new Grab();

    /** Connects GNOME's grabs to {@link grab} */
    readonly gnome_grab = new GnomeGrab(this, this.grab);

    /** Reads the gaps and the scale factor, and lays the trees out again when they change */
    readonly gnome_sizes = new GnomeSizes(this);
    /** Connects GNOME's windows to {@link windows} */
    readonly gnome_windows = new GnomeWindows(this);

    /** Lays out the tree and moves its windows in GNOME */
    readonly gnome_layout = new GnomeLayout(this);

    /** Connects GNOME's workspaces to the trees and the focus */
    readonly gnome_workspaces = new GnomeWorkspaces(this);

    /** The monitors as last seen, which the trees are fitted to */
    readonly monitors = new Monitors<MonitorID, Mtk.Rectangle>(monitorID(global.display.get_primary_monitor()));

    /** Reads the monitors from GNOME, and fits or moves the trees when they change */
    readonly gnome_monitors = new GnomeMonitors(this, this.monitors);

    /** Misc GLib timeouts that will need to be removed when the extension is `disable`d. */
    readonly timeouts = new Set<number>();

    /** Which windows were focused most recently, overall and on each workspace */
    readonly focus_history = new FocusHistory<WindowId, WorkspaceID>((a, b) => a === b);

    /** Initially set to true when the extension is initializing */
    init: boolean = true;

    was_locked: boolean = false;

    /** The signals connected to global objects, which are disconnected when the extension is disabled */
    private readonly signals = new Signals<GObject.Object | Misc.signals.EventEmitter>();

    /** Draws the tab bars of the tree's tabbed leaves again */
    readonly tab_bars: TabBars = {
        update: leaf => {
            const gnome_forest = this.gnome_auto_tiling.gnome_forest;
            if (gnome_forest) this.gnome_layout.update_stack(gnome_forest.forest, leaf);
        },
    };

    /** What the tree needs from the extension */
    readonly tree_env: TreeEnv = {
        workspaces: new MutterWorkspaces(),
        tabs: this.tab_bars,
        sizes: this.sizes,
        has_window: window => this.windows.has(window),
        has_focus: window => this.windows.get(window)?.handle.meta.has_focus() ?? false,
        primary_monitor: () => monitorID(global.display.get_primary_monitor()),
        work_area: monitor => this.desktop.work_area(monitor),
        smart_gaps: () => this.settings.get_smart_gaps(),
        workspaces_only_on_primary: () => this.settings.get_workspaces_only_on_primary(),
        active_workspace: () => global.workspace_manager.get_active_workspace(),
        warn: message => Log.warn(message),
    };

    /** The settings that decide which windows may be tiled */
    readonly rules: TilingRules = {
        oversized: () => [this.settings.get_oversized_window_width(), this.settings.get_oversized_window_height()],
        shall_float: (wm_class, title) => this.conf.window_shall_float(wm_class, title),
    };

    /** The movements that have been queued for windows */
    movements: Map<WindowId, Rect> = new Map();

    /** The windows that are snapped to the grid */
    snapped: Set<WindowId> = new Set();

    /** Every window that the extension manages */
    readonly windows = new Windows<mutter.MutterWindow>();

    // Systems

    /** Switches auto-tiling on and off, and holds the auto-tiler while it's on */
    readonly gnome_auto_tiling = new GnomeAutoTiling(this.settings, this);

    /** Moves the keyboard focus to the window or tab in a direction */
    readonly gnome_focus = new GnomeFocus(this);

    /** Calculates window placements when tiling and focus-switching */
    readonly gnome_tiling_mode = new GnomeTilingMode(this);

    constructor(extension: ShatterShellExtension, conf: Config.Config) {
        this.extension = extension;

        this.gnome_sizes.load();

        this.conf = conf;
        this.gnome_exceptions = new GnomeExceptions(conf, this);

        // The parts above GnomeWindows listen to what happens to the windows, in this order
        this.gnome_grab.listen();
        this.gnome_exceptions.listen();
        this.gnome_tiling_mode.listen();
        this.gnome_workspaces.listen();
        this.gnome_auto_tiling.listen();
    }

    // System interface

    // Extension methods

    on_overview_shown() {
        this.gnome_tiling_mode.exit_modes();
        this.gnome_grab.cancel();
    }

    /** Begin listening for signals from windows, and add any pre-existing windows. */
    signals_attach() {
        this.gnome_theme.attach(this.signals);

        this.gnome_tiling_mode.queue.start(100, movement => {
            movement();
            return true;
        });

        this.gnome_monitors.attach(this.signals);

        this.signals.connect(this.settings.ext, settings =>
            settings.connect('changed::active-hint', () => this.gnome_windows.show_border_on_focused()),
        );

        this.gnome_sizes.attach(this.signals);

        this.signals.connect(sessionMode, () =>
            sessionMode.connect('updated', () => {
                if (indicator) {
                    indicator.button.visible = !sessionMode.isLocked;
                }

                if (sessionMode.isLocked) {
                    this.gnome_tiling_mode.exit_modes();
                }
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('showing', () => {
                this.main_loop.later(() => this.on_overview_shown());
            }),
        );

        this.signals.connect(overview, () =>
            overview.connect('hiding', () => {
                const window = this.gnome_windows.get_focused_window();
                if (window) {
                    this.gnome_windows.on_focused(window);
                }
            }),
        );

        // We have to connect this signal in an idle_add; otherwise work areas stop being calculated
        this.main_loop.later(() => {
            if (screenShield?.locked) this.gnome_monitors.update();

            this.gnome_windows.attach_focus(this.signals);

            const window = this.gnome_windows.get_focused_window();
            if (window) {
                this.gnome_windows.on_focused(window);
            }

            return false;
        });

        this.gnome_grab.attach(this.signals);
        this.gnome_windows.attach(this.signals);

        this.gnome_workspaces.attach(this.signals);

        // Modes

        this.gnome_auto_tiling.restore();

        // Post-init

        if (this.init) {
            for (const window of this.gnome_windows.tab_list(Meta.TabList.NORMAL, null)) {
                this.gnome_windows.add_later(window.handle.meta);
            }

            this.main_loop.later(() => (this.init = false));
        } else {
            this.gnome_windows.reconnect_each_windows_signals();
        }
    }

    signals_remove() {
        this.signals.disconnect_all();

        this.gnome_windows.detach();

        for (const tag of this.timeouts) {
            GLib.source_remove(tag);
        }
        this.timeouts.clear();
        this.gnome_workspaces.cancel();

        this.gnome_grab.cancel();

        this.gnome_monitors.cancel();
        this.gnome_monitors.detach();

        this.gnome_tiling_mode.queue.stop();
    }
}

let ext: Ext | null = null;
let indicator: Indicator | null = null;

export default class ShatterShellExtension extends Extension {
    // oxlint-disable-next-line typescript/no-misused-promises typescript/strict-void-return max-statements
    override async enable() {
        Log.settings = this.getSettings();
        Log.info('enable');

        if (!ext) {
            const config = new Config.Config();
            await config.reload();

            ext = new Ext(this, config);

            ext.main_loop.later(() => {
                if (ext?.gnome_auto_tiling.gnome_forest) ext.gnome_tiling_mode.snap_all();
            });
        } else {
            ext.extension = this;
        }

        ext.gnome_theme.reload();
        ext.main_loop.later(() => ext!.gnome_theme.load());

        if (ext.was_locked) {
            ext.was_locked = false;
            return;
        }

        ext.signals_attach();

        layoutManager.addChrome(ext.overlay.actor);

        if (!indicator) {
            indicator = new PanelSettings.Indicator(ext);
            panel.addToStatusArea('shatter-shell', indicator.button);
        }

        ext.keybindings.enable(ext.keybindings.global).enable(ext.keybindings.window_focus);
        if (ext.settings.get_need_overrides_setup()) {
            const path = get_current_path() + '/shortcuts_dialog/main.js';
            GLib.spawn_command_line_async(`gjs --module "${path}" -- --need-overrides-setup`);
        }

        if (ext.settings.get_tile_by_default()) {
            ext.gnome_auto_tiling.on();
        }
    }

    override disable() {
        Log.info('disable');

        if (ext) {
            if (sessionMode.isLocked) {
                ext.was_locked = true;
                return;
            }

            ext.signals_remove();
            ext.gnome_tiling_mode.exit_modes();
            ext.gnome_windows.hide_all_borders();

            layoutManager.removeChrome(ext.overlay.actor);

            ext.keybindings.disable(ext.keybindings.global).disable(ext.keybindings.window_focus);

            if (ext.gnome_auto_tiling.gnome_forest) {
                ext.gnome_auto_tiling.gnome_forest.destroy();
                ext.gnome_auto_tiling.gnome_forest = null;
            }

            ext.extension = null;
        }

        if (indicator) {
            indicator.destroy();
            indicator = null;
        }

        Log.settings = null;
    }
}
