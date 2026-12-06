import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import type { ExtensionSettings } from '../settings/settings.js';
import type { GnomeOverlay } from '../tiler/gnome_overlay.js';
import type { GShatterWindow, StackLookup } from './g_shatter_window.js';
import type { GnomeWindows } from './gnome_windows.js';

import * as utils from '../common/utils.js';
import { DEFAULT_HINT_COLOR } from '../settings/settings.js';

/** Contains SourceID of an active hint operation. */
let ACTIVE_HINT_SHOW_ID: number | null = null;

/**
 * The active hint of a window: the border drawn around it while it has the focus, and around its tab
 * bar if it's in a stack. Its color is also the overlay's.
 */
export class GnomeBorder {
    /** The border's actor, until the window is destroyed */
    actor: St.Bin | null = new St.Bin({
        style_class: 'shatter-shell-active-hint shatter-shell-border-normal',
    });

    /** The width of the border, from the theme */
    private size = 0;

    constructor(
        private readonly window: GShatterWindow,
        private readonly settings: ExtensionSettings,
        private readonly overlay: GnomeOverlay,
        private readonly gnome_windows: GnomeWindows,
        private readonly stacks: StackLookup,
    ) {
        this.bind_hint_events();

        if (this.actor) global.window_group.add_child(this.actor);

        this.hide();
        this.restack();
        this.update_layout();

        if (window.meta.get_compositor_private<Meta.WindowActor | null>()?.get_stage()) this.on_style_changed();
    }

    destroy() {
        this.actor?.destroy();
        this.actor = null;
    }

    private bind_hint_events() {
        if (!this.actor) return;

        const settings = this.settings;
        const change_id = settings.ext.connect('changed', (_, key) => {
            if (this.actor) {
                if (key === 'hint-color-rgba') {
                    this.update_hint_colors();
                }
            }
            return false;
        });

        this.actor.connect('destroy', () => {
            settings.ext.disconnect(change_id);
        });
        this.actor.connect('style-changed', () => {
            this.on_style_changed();
        });

        this.update_hint_colors();
    }

    /** Gives the border the hint color, and the overlay the same color, but faint */
    private update_hint_colors() {
        // TODO: Probably move overlay color/opacity to prefs.js in future.
        const overlay_alpha_uint8 = 77;

        const settings = this.settings;
        const hint_color_rgba = settings.get_hint_color_rgba();
        let [valid, overlay_color] = Cogl.Color.from_string(hint_color_rgba);

        if (!valid || utils.is_dark(overlay_color)) {
            // too dark, use the blue overlay
            [, overlay_color] = Cogl.Color.from_string(DEFAULT_HINT_COLOR);
        }

        overlay_color.alpha = overlay_alpha_uint8;

        this.overlay.actor.set_style(`background: ${utils.fmtRgba(overlay_color)}`);

        this.update_style();
    }

    private on_style_changed() {
        if (!this.actor) return;
        this.size = this.actor.get_theme_node().get_border_width(St.Side.TOP);
    }

    show() {
        if (!this.actor) return;

        this.restack();
        this.update_style();
        if (this.settings.get_active_hint()) {
            const border = this.actor;

            const permitted = () => {
                return (
                    this.window.actor_exists()
                    && this.gnome_windows.get_focused_window()?.handle === this.window
                    && !this.window.meta.is_fullscreen()
                    && (!this.window.is_single_max_screen() || this.window.is_snap_edge())
                    && !this.window.meta.minimized
                );
            };

            if (permitted()) {
                if (this.window.meta.appears_focused) {
                    border.show();

                    // Focus will be re-applied to fix windows moving across workspaces
                    let applications = 0;

                    // Ensure that the border is shown
                    if (ACTIVE_HINT_SHOW_ID !== null) GLib.source_remove(ACTIVE_HINT_SHOW_ID);
                    ACTIVE_HINT_SHOW_ID = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                        if ((applications > 4 && !this.window.same_workspace()) || !permitted()) {
                            ACTIVE_HINT_SHOW_ID = null;
                            return GLib.SOURCE_REMOVE;
                        }

                        applications += 1;
                        border.show();
                        return GLib.SOURCE_CONTINUE;
                    });
                }
            }
        }
    }

    /**
     * Places the border directly above the window, so that whatever mutter stacks above the window,
     * such as its dialogs or an always-on-top window, covers its border too. Mutter reorders the window
     * actors whenever it restacks, so GnomeWindows calls this on every restack for the focused window.
     */
    restack() {
        this.update_layout();
        if (
            this.window.meta.is_fullscreen()
            || (this.window.is_single_max_screen() && !this.window.is_snap_edge())
            || this.window.meta.minimized
        ) {
            this.hide();
        }

        const border = this.actor;
        const actor = this.window.meta.get_compositor_private<Meta.WindowActor | null>();
        if (border && actor && border.get_parent() === actor.get_parent()) {
            global.window_group.set_child_above_sibling(border, actor);
        }
    }

    hide() {
        const b = this.actor;
        if (b) b.hide();
    }

    update_layout() {
        let { x, y, width, height } = this.window.meta.get_frame_rect();

        const border = this.actor;
        if (border) {
            const borderSize = this.window.is_max_screen() || this.window.is_snap_edge() ? 0 : this.size;

            const tabs = this.stacks.tabs_of(this.window.id);
            let dimensions: [number, number, number, number] | null = null;

            if (tabs) {
                // Around the tab bar too, unless the window fills its monitor or is grabbed
                const tab_height = borderSize === 0 || this.window.grab ? 0 : tabs.tab_height;

                dimensions = [
                    x - borderSize,
                    y - tab_height - borderSize,
                    width + 2 * borderSize,
                    height + tab_height + 2 * borderSize,
                ];
            } else {
                dimensions = [x - borderSize, y - borderSize, width + 2 * borderSize, height + 2 * borderSize];
            }

            if (dimensions) {
                [x, y, width, height] = dimensions;

                const workspace = this.window.meta.get_workspace() as Meta.Workspace | null;
                if (workspace == null) return;

                const screen = workspace.get_work_area_for_monitor(this.window.monitor_id());
                width = Math.min(width, screen.x + screen.width);
                height = Math.min(height, screen.y + screen.height);

                border.set_position(x, y);
                border.set_size(width, height);
            }
        }
    }

    update_style() {
        const { settings } = this;
        const hint_color_rgba = settings.get_hint_color_rgba();
        const radius_value = settings.get_active_hint_border_radius();
        if (this.actor) {
            this.actor.set_style(`border-color: ${hint_color_rgba}; border-radius: ${radius_value}px;`);
        }
    }
}
