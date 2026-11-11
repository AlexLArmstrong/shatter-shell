import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { TreeEnv } from './core/forest.js';
import type { ShellSignals } from './gnome/shell_signals.js';
import type { Indicator } from './panel_settings.js';

import * as Config from './config.js';
import { GnomeAutoTiling } from './gnome/gnome_auto_tiling.js';
import { GnomeExceptions } from './gnome/gnome_exceptions.js';
import { GnomeFocus } from './gnome/gnome_focus.js';
import { GnomeForest } from './gnome/gnome_forest.js';
import { GnomeGrab } from './gnome/gnome_grab.js';
import { GnomeLayout } from './gnome/gnome_layout.js';
import { GnomeMonitors } from './gnome/gnome_monitors.js';
import { GnomeOverlay } from './gnome/gnome_overlay.js';
import { GnomeSizes } from './gnome/gnome_sizes.js';
import { GnomeTheme } from './gnome/gnome_theme.js';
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
import { Stack } from './stack.js';
const { layoutManager, overview, panel, screenShield } = Main;

import type { TabBars } from './core/node.js';
import type { TilingRules } from './core/window.js';

import { FocusHistory } from './core/focus_history.js';
import { Grab } from './core/grab.js';
import { LayoutSizes } from './core/layout_sizes.js';
import { Monitors } from './core/monitors.js';
import { Signals } from './core/signals.js';
import { Startup } from './core/startup.js';
import { TilingMode } from './core/tiling_mode.js';
import { Windows } from './core/windows.js';
import { Log } from './log.js';
import { get_current_path } from './paths.js';
const { monitorID } = Lib;

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

export class Ext {
    extension: ShatterShellExtension | null;

    // What the parts share, which needs nothing else

    /** Manage interactions with GSettings */
    readonly settings = new Settings.ExtensionSettings();

    readonly conf: Config.Config;

    /** Runs callbacks from the main loop once it's idle, in order */
    readonly main_loop = new MainLoop();

    /** The signals connected to global objects, which are disconnected when the extension is disabled */
    private readonly signals: ShellSignals = new Signals();

    /** Where the user is, and what the monitors leave for windows */
    readonly desktop = new MutterDesktop();

    /** Every window that the extension manages */
    readonly windows = new Windows<mutter.MutterWindow>();

    /** Which windows were focused most recently, overall and on each workspace */
    readonly focus_history = new FocusHistory<WindowId, WorkspaceID>((a, b) => a === b);

    /** The sizes in pixels that the layout uses: the gaps, the snap-to-grid cells, and the scale factor */
    readonly sizes = new LayoutSizes(St.ThemeContext.get_for_stage(global.stage).scale_factor);

    /** The window that the user is grabbing, if any */
    readonly grab = new Grab();

    /** The window that the keyboard's tiling mode tiles, if it's on */
    readonly tiling_mode = new TilingMode();

    /** Shows where a window goes, as it's grabbed or tiled by keyboard */
    readonly overlay = new GnomeOverlay();

    /** The monitors as last seen, which the trees are fitted to */
    readonly monitors = new Monitors<MonitorID, Mtk.Rectangle>(monitorID(global.display.get_primary_monitor()));

    /** Whether the extension is still starting, while it adds the windows that were there already */
    readonly startup = new Startup();

    /** Animate window movements */
    animate_windows: boolean = true;

    was_locked: boolean = false;

    /** The settings that decide which windows may be tiled */
    readonly rules: TilingRules = {
        oversized: () => [this.settings.get_oversized_window_width(), this.settings.get_oversized_window_height()],
        shall_float: (wm_class, title) => this.conf.window_shall_float(wm_class, title),
    };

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

    // The GNOME parts, each built from what it uses, in the order of what they use

    /** Connects GNOME's windows to {@link windows} */
    readonly gnome_windows: GnomeWindows;

    /** Lays out the tree and moves its windows in GNOME */
    readonly gnome_layout: GnomeLayout;

    /** Switches auto-tiling on and off, and holds the auto-tiler while it's on */
    readonly gnome_auto_tiling: GnomeAutoTiling;

    /** Moves the keyboard focus to the window or tab in a direction */
    readonly gnome_focus: GnomeFocus;

    /** Reads the monitors from GNOME, and fits or moves the trees when they change */
    readonly gnome_monitors: GnomeMonitors;

    /** The keyboard's tiling mode */
    readonly gnome_tiling_mode: GnomeTilingMode;

    /** The extension's keys, and what they do */
    readonly keybindings: Keybindings.Keybindings;

    /** Connects GNOME's grabs to {@link grab} */
    readonly gnome_grab: GnomeGrab;

    /** Reads the layout's sizes from the settings and the theme, and lays the trees out again */
    readonly gnome_sizes: GnomeSizes;

    /** Connects GNOME's workspaces to the trees and the focus */
    readonly gnome_workspaces: GnomeWorkspaces;

    /** Opens the floating exceptions, and applies them to the windows */
    readonly gnome_exceptions: GnomeExceptions;

    /** Loads the extension's stylesheet that goes with GNOME's color scheme */
    readonly gnome_theme: GnomeTheme;

    constructor(extension: ShatterShellExtension, conf: Config.Config) {
        this.extension = extension;
        this.conf = conf;

        const { settings, main_loop, signals, desktop, windows, focus_history, sizes, grab, overlay } = this;
        const { rules, tab_bars, tiling_mode, startup } = this;

        const gnome_windows = (this.gnome_windows = new GnomeWindows(
            settings,
            conf,
            rules,
            main_loop,
            signals,
            desktop,
            windows,
            focus_history,
            (entity, meta, app) =>
                new mutter.MutterWindow(
                    entity,
                    meta,
                    app,
                    settings,
                    windows,
                    main_loop,
                    overlay,
                    this.gnome_windows,
                    this.gnome_auto_tiling,
                ),
        ));
        const gnome_layout = (this.gnome_layout = new GnomeLayout(
            settings,
            windows,
            sizes,
            grab,
            tiling_mode,
            overlay,
            gnome_windows,
        ));
        const gnome_auto_tiling = (this.gnome_auto_tiling = new GnomeAutoTiling(
            settings,
            rules,
            main_loop,
            desktop,
            windows,
            startup,
            this.tree_env,
            gnome_windows,
            forest =>
                new GnomeForest(
                    settings,
                    rules,
                    main_loop,
                    desktop,
                    windows,
                    focus_history,
                    overlay,
                    startup,
                    tab_bars,
                    gnome_windows,
                    gnome_layout,
                    leaf => new Stack(leaf, settings, sizes, windows, tab_bars, main_loop, grab, gnome_windows),
                    forest,
                ),
        ));
        const gnome_focus = (this.gnome_focus = new GnomeFocus(windows, gnome_windows, gnome_auto_tiling));
        const gnome_monitors = (this.gnome_monitors = new GnomeMonitors(
            settings,
            main_loop,
            signals,
            desktop,
            windows,
            gnome_layout,
            gnome_auto_tiling,
            this.monitors,
        ));
        const gnome_tiling_mode = (this.gnome_tiling_mode = new GnomeTilingMode(
            rules,
            main_loop,
            desktop,
            windows,
            sizes,
            tiling_mode,
            overlay,
            tab_bars,
            gnome_windows,
            gnome_layout,
            gnome_auto_tiling,
            gnome_focus,
        ));
        this.keybindings = new Keybindings.Keybindings(
            settings,
            main_loop,
            gnome_windows,
            gnome_auto_tiling,
            gnome_focus,
            gnome_tiling_mode,
        );
        this.gnome_grab = new GnomeGrab(
            settings,
            rules,
            main_loop,
            signals,
            desktop,
            windows,
            sizes,
            overlay,
            gnome_windows,
            gnome_layout,
            gnome_auto_tiling,
            gnome_focus,
            gnome_tiling_mode,
            grab,
        );
        this.gnome_sizes = new GnomeSizes(
            settings,
            signals,
            windows,
            sizes,
            gnome_windows,
            gnome_layout,
            gnome_auto_tiling,
            gnome_tiling_mode,
        );
        this.gnome_workspaces = new GnomeWorkspaces(
            rules,
            main_loop,
            signals,
            desktop,
            windows,
            focus_history,
            gnome_windows,
            gnome_auto_tiling,
            gnome_monitors,
            gnome_tiling_mode,
        );
        this.gnome_exceptions = new GnomeExceptions(
            conf,
            rules,
            main_loop,
            windows,
            startup,
            gnome_windows,
            gnome_auto_tiling,
        );
        this.gnome_theme = new GnomeTheme(settings, main_loop, signals);

        this.gnome_sizes.load();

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
        this.gnome_theme.attach();

        this.gnome_tiling_mode.queue.start(100, movement => {
            movement();
            return true;
        });

        this.gnome_monitors.attach();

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

            this.gnome_windows.attach_focus();

            const window = this.gnome_windows.get_focused_window();
            if (window) {
                this.gnome_windows.on_focused(window);
            }

            return false;
        });

        this.gnome_grab.attach();
        this.gnome_windows.attach();

        this.gnome_workspaces.attach();

        this.gnome_sizes.attach();

        // Modes

        this.gnome_auto_tiling.restore();

        // Post-init

        if (this.startup.starting) {
            for (const window of this.gnome_windows.tab_list(Meta.TabList.NORMAL, null)) {
                this.gnome_windows.add_later(window.handle.meta);
            }

            this.main_loop.later(() => this.startup.finish());
        } else {
            this.gnome_windows.reconnect_each_windows_signals();
        }
    }

    signals_remove() {
        this.signals.disconnect_all();

        this.gnome_windows.detach();

        this.main_loop.stop();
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
            indicator = new PanelSettings.Indicator(
                ext.settings,
                ext.main_loop,
                ext.gnome_exceptions,
                ext.gnome_auto_tiling,
                this,
            );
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
