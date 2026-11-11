import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import type { Windows } from '../core/windows.js';
import type { ExtensionSettings } from '../settings.js';
import type { GnomeOverlay } from './gnome_overlay.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MutterWindow, StackLookup } from './mutter_window.js';

import { DEFAULT_HINT_COLOR } from '../settings.js';
import * as utils from '../utils.js';

/** Contains SourceID of a restack operation. Used to prevent multiple restacks. */
let SCHEDULED_RESTACK: number | null = null;

/** Contains SourceID of an active hint operation. */
let ACTIVE_HINT_SHOW_ID: number | null = null;

export enum RESTACK_STATE {
    RAISED,
    WORKSPACE_CHANGED,
    NORMAL,
}

enum RESTACK_SPEED {
    RAISED = 430,
    WORKSPACE_CHANGED = 300,
    NORMAL = 200,
}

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
        private readonly window: MutterWindow,
        private readonly windows: Windows<MutterWindow>,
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

    /** Destroys the border, as its window is destroyed */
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

    /**
     * Adjust the colors for:
     * - border hint
     * - overlay
     */
    private update_hint_colors() {
        // TODO: Probably move overlay color/opacity to prefs.js in future.
        // For now, mimic the hint color with lower opacity.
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
     * Sort the window group/always top group with each window border
     * @param updateState NORMAL, RAISED, WORKSPACE_CHANGED
     */
    restack(updateState: RESTACK_STATE = RESTACK_STATE.NORMAL) {
        this.update_layout();
        if (
            this.window.meta.is_fullscreen()
            || (this.window.is_single_max_screen() && !this.window.is_snap_edge())
            || this.window.meta.minimized
        ) {
            this.hide();
        }

        let restackSpeed = RESTACK_SPEED.NORMAL;

        switch (updateState) {
            case RESTACK_STATE.NORMAL:
                restackSpeed = RESTACK_SPEED.NORMAL;
                break;
            case RESTACK_STATE.RAISED:
                restackSpeed = RESTACK_SPEED.RAISED;
                break;
            case RESTACK_STATE.WORKSPACE_CHANGED:
                restackSpeed = RESTACK_SPEED.WORKSPACE_CHANGED;
                break;
        }

        let restacks = 0;

        const action = () => {
            const count = restacks;
            restacks += 1;

            if (!this.window.actor_exists() && count === 0) return true;

            if (count === 3) {
                if (SCHEDULED_RESTACK !== null) GLib.source_remove(SCHEDULED_RESTACK);
                SCHEDULED_RESTACK = null;
            }

            const border = this.actor;
            const actor = this.window.meta.get_compositor_private<Meta.WindowActor | null>();
            const win_group = global.window_group;

            if (actor && border) {
                this.update_layout();
                // move the border above the window group first
                win_group.set_child_above_sibling(border, null);

                if (this.always_top_windows.length > 0) {
                    // honor the always-top windows
                    for (const above_actor of this.always_top_windows) {
                        if (actor != above_actor) {
                            if (border.get_parent() === above_actor.get_parent()) {
                                win_group.set_child_below_sibling(border, above_actor);
                            }
                        }
                    }

                    // Move the border above the current window actor
                    if (border.get_parent() === actor.get_parent()) {
                        win_group.set_child_above_sibling(border, actor);
                    }
                }

                // Honor transient windows
                for (const window of this.windows.values()) {
                    const parent = window.handle.meta.get_transient_for();
                    const window_actor = window.handle.meta.get_compositor_private<Meta.WindowActor | null>();
                    if (!parent || !window_actor) continue;
                    const parent_actor = parent.get_compositor_private<Meta.WindowActor | null>();
                    if (!parent_actor && parent_actor !== actor) continue;
                    win_group.set_child_below_sibling(border, window_actor);
                }
            }

            return true;
        };

        if (SCHEDULED_RESTACK !== null) GLib.source_remove(SCHEDULED_RESTACK);
        SCHEDULED_RESTACK = GLib.timeout_add(GLib.PRIORITY_LOW, restackSpeed, action);
    }

    get always_top_windows(): Meta.WindowActor[] {
        const above_windows: Meta.WindowActor[] = [];

        for (const actor of global.get_window_actors()) {
            const window = actor.get_meta_window();
            if (window && window.is_above()) above_windows.push(actor);
        }

        return above_windows;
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

            const tabs = this.stacks.tabs_of(this.window.entity);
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
