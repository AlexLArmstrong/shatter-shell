import type Mtk from 'gi://Mtk';

import St from 'gi://St';

import type { Config } from './config.js';
import type { TreeEnv } from './core/forest.js';
import type { TabBars } from './core/node.js';
import type { TilingRules } from './core/window.js';
import type { ShellSignals } from './gnome/shell_signals.js';

import { FocusHistory } from './core/focus_history.js';
import { Grab } from './core/grab.js';
import { monitorID } from './core/ids.js';
import { LayoutSizes } from './core/layout_sizes.js';
import { Monitors } from './core/monitors.js';
import { Signals } from './core/signals.js';
import { Startup } from './core/startup.js';
import { TilingMode } from './core/tiling_mode.js';
import { Windows } from './core/windows.js';
import { GnomeAutoTiling } from './gnome/gnome_auto_tiling.js';
import { GnomeDrop } from './gnome/gnome_drop.js';
import { GnomeExceptions } from './gnome/gnome_exceptions.js';
import { GnomeFocus } from './gnome/gnome_focus.js';
import { GnomeForest } from './gnome/gnome_forest.js';
import { GnomeGrab } from './gnome/gnome_grab.js';
import { GnomeGrid } from './gnome/gnome_grid.js';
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
import { MutterWindow } from './gnome/mutter_window.js';
import { MutterWorkspaces } from './gnome/mutter_workspaces.js';
import { Stack } from './gnome/stack.js';
import { Keybindings } from './keybindings.js';
import { Log } from './log.js';
import { ExtensionSettings } from './settings.js';

/** The parts of the extension that its start and stop drive. The others are only known to these. */
export interface Parts {
    readonly settings: ExtensionSettings;
    readonly main_loop: MainLoop;
    readonly signals: ShellSignals;
    readonly overlay: GnomeOverlay;
    readonly startup: Startup;
    readonly keybindings: Keybindings;
    readonly gnome_windows: GnomeWindows;
    readonly gnome_auto_tiling: GnomeAutoTiling;
    readonly gnome_monitors: GnomeMonitors;
    readonly gnome_tiling_mode: GnomeTilingMode;
    readonly gnome_grid: GnomeGrid;
    readonly gnome_grab: GnomeGrab;
    readonly gnome_sizes: GnomeSizes;
    readonly gnome_workspaces: GnomeWorkspaces;
    readonly gnome_exceptions: GnomeExceptions;
    readonly gnome_theme: GnomeTheme;
}

/**
 * Builds the extension's parts, each from the parts it uses, in the order of what they use, and has
 * the parts above GnomeWindows listen to what happens to the windows, in the order that matters.
 */
export function build_parts(conf: Config): Parts {
    // What the parts share, which needs nothing else
    const settings = new ExtensionSettings();
    const main_loop = new MainLoop();
    const signals: ShellSignals = new Signals();
    const desktop = new MutterDesktop();
    const windows = new Windows<MutterWindow>();
    const focus_history = new FocusHistory<WindowId, WorkspaceID>((a, b) => a === b);
    const sizes = new LayoutSizes(St.ThemeContext.get_for_stage(global.stage).scale_factor);
    const grab = new Grab();
    const tiling_mode = new TilingMode();
    const overlay = new GnomeOverlay();
    const monitors = new Monitors<MonitorID, Mtk.Rectangle>(monitorID(global.display.get_primary_monitor()));
    const startup = new Startup();

    /** The settings that decide which windows may be tiled */
    const rules: TilingRules = {
        oversized: () => [settings.get_oversized_window_width(), settings.get_oversized_window_height()],
        shall_float: (wm_class, title) => conf.window_shall_float(wm_class, title),
    };

    /** Draws the tab bars of the tree's tabbed leaves again */
    const tab_bars: TabBars = {
        update: leaf => {
            const gnome_forest = gnome_auto_tiling.gnome_forest;
            if (gnome_forest) gnome_layout.update_stack(gnome_forest.forest, leaf);
        },
    };

    /** What the tree needs from GNOME */
    const tree_env: TreeEnv = {
        workspaces: new MutterWorkspaces(),
        tabs: tab_bars,
        sizes,
        has_window: window => windows.has(window),
        has_focus: window => windows.get(window)?.handle.meta.has_focus() ?? false,
        primary_monitor: () => monitorID(global.display.get_primary_monitor()),
        work_area: monitor => desktop.work_area(monitor),
        smart_gaps: () => settings.get_smart_gaps(),
        workspaces_only_on_primary: () => settings.get_workspaces_only_on_primary(),
        active_workspace: () => global.workspace_manager.get_active_workspace(),
        warn: message => Log.warn(message),
    };

    // The GNOME parts, each built from what it uses
    const gnome_windows: GnomeWindows = new GnomeWindows(
        settings,
        conf,
        rules,
        main_loop,
        signals,
        desktop,
        windows,
        focus_history,
        (entity, meta, app) =>
            new MutterWindow(
                entity,
                meta,
                app,
                settings,
                windows,
                main_loop,
                overlay,
                gnome_windows,
                gnome_auto_tiling,
            ),
    );
    const gnome_layout = new GnomeLayout(settings, windows, sizes, grab, tiling_mode, overlay, gnome_windows);
    const gnome_auto_tiling: GnomeAutoTiling = new GnomeAutoTiling(
        settings,
        rules,
        main_loop,
        desktop,
        windows,
        startup,
        tree_env,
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
    );
    const gnome_focus = new GnomeFocus(windows, gnome_windows, gnome_auto_tiling);
    const gnome_monitors = new GnomeMonitors(
        settings,
        main_loop,
        signals,
        desktop,
        windows,
        gnome_layout,
        gnome_auto_tiling,
        monitors,
    );
    const gnome_grid = new GnomeGrid(rules, desktop, windows, sizes);
    const gnome_drop = new GnomeDrop(settings, desktop, windows, gnome_windows);
    const gnome_tiling_mode = new GnomeTilingMode(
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
    );
    const keybindings = new Keybindings(
        settings,
        main_loop,
        gnome_windows,
        gnome_auto_tiling,
        gnome_focus,
        gnome_tiling_mode,
    );
    const gnome_grab = new GnomeGrab(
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
        gnome_grid,
        gnome_drop,
        grab,
    );
    const gnome_sizes = new GnomeSizes(
        settings,
        signals,
        windows,
        sizes,
        gnome_windows,
        gnome_layout,
        gnome_auto_tiling,
        gnome_grid,
    );
    const gnome_workspaces = new GnomeWorkspaces(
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
    const gnome_exceptions = new GnomeExceptions(
        conf,
        rules,
        main_loop,
        windows,
        startup,
        gnome_windows,
        gnome_auto_tiling,
    );
    const gnome_theme = new GnomeTheme(settings, main_loop, signals);

    gnome_sizes.load();

    // The parts above GnomeWindows listen to what happens to the windows, in this order
    gnome_grab.listen();
    gnome_exceptions.listen();
    gnome_tiling_mode.listen();
    gnome_workspaces.listen();
    gnome_auto_tiling.listen();

    return {
        settings,
        main_loop,
        signals,
        overlay,
        startup,
        keybindings,
        gnome_windows,
        gnome_auto_tiling,
        gnome_monitors,
        gnome_tiling_mode,
        gnome_grid,
        gnome_grab,
        gnome_sizes,
        gnome_workspaces,
        gnome_exceptions,
        gnome_theme,
    };
}
