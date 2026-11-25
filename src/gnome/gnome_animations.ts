import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Signals } from '../core/signals.js';
import type { ExtensionSettings } from '../settings.js';
import type { MutterWindow } from './mutter_window.js';

import { ease_named, stop_named, transitions } from './transitions.js';

/**
 * GNOME's size change duration from
 * https://github.com/GNOME/mutter/blob/gnome-50/src/compositor/plugins/default.c#L54
 */
const WINDOW_GEOMETRY_ANIMATION_DURATION = 250;

interface WindowAnimation {
    actor_clone: Clutter.Actor;
    destroy_signal?: SignalID;
}

/** Animates the movements of windows, except while GNOME animates them itself */
export class GnomeAnimations {
    constructor(
        private readonly signals: Signals<any>,
        private readonly settings: ExtensionSettings,
    ) {}

    private readonly animations = new Map<Meta.WindowActor, WindowAnimation>();

    private readonly animated_by_gnome = new Set<Meta.WindowActor>();

    /** The windows whose effects completed in this pass of the main loop */
    private readonly just_completed = new Set<Meta.WindowActor>();

    private readonly watched = new Set<Meta.WindowActor>();

    private just_completed_idle: number | null = null;

    attach() {
        const wm = global.window_manager;
        this.signals.connect_with(wm, () => wm.connect('map', (_, actor) => this.effect_started(actor)));
        this.signals.connect_with(wm, () => wm.connect('minimize', (_, actor) => this.effect_started(actor)));
        this.signals.connect_with(wm, () => wm.connect('unminimize', (_, actor) => this.effect_started(actor)));
        this.signals.connect_with(wm, () => wm.connect('size-change', (_, actor) => this.effect_started(actor)));

        // Watch each window from its creation, before its first effect, which GNOME may complete at once
        const display = global.display;
        this.signals.connect_with(display, () =>
            display.connect('window-created', (_, meta) => {
                const actor = meta.get_compositor_private<Meta.WindowActor | null>();
                if (actor) this.watch_effects(actor);
            }),
        );
        for (const actor of global.get_window_actors()) this.watch_effects(actor);
    }

    animate_move(window: MutterWindow, actor: Meta.WindowActor, movement: Mtk.Rectangle) {
        if (this.animated_by_gnome.has(actor) || !this.settings.get_animate_windows()) {
            this.stop(actor);
        } else {
            this.start(window, actor, movement);
        }
    }

    private watch_effects(actor: Meta.WindowActor) {
        if (this.watched.has(actor)) return;

        this.watched.add(actor);
        this.signals.connect_with(actor, () => actor.connect('effects-completed', () => this.effects_completed(actor)));
        this.signals.connect_with(actor, () =>
            actor.connect('destroy', () => {
                this.signals.forget_source(actor);
                this.watched.delete(actor);
                this.animated_by_gnome.delete(actor);
                this.just_completed.delete(actor);
            }),
        );
    }

    private effect_started(actor: Meta.WindowActor) {
        this.stop(actor);

        if (!this.watched.has(actor)) {
            // Missed when it was created, so it may have completed already. Rather animate its
            // movements during this effect than never again.
            this.watch_effects(actor);
            return;
        }

        // GNOME's handler runs before this one, and completes an effect that it doesn't animate at once
        if (!this.just_completed.has(actor)) this.animated_by_gnome.add(actor);
    }

    private effects_completed(actor: Meta.WindowActor) {
        this.animated_by_gnome.delete(actor);
        this.just_completed.add(actor);

        this.just_completed_idle ??= GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this.just_completed.clear();
            this.just_completed_idle = null;
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Animates a window movement.
     *
     * Creates a clone of the window's contents and fades it out to zero opacity.
     * The real window and the clone are transitioned together to their target rect.
     *
     * This is based on Mutter's size_change transition:
     * https://github.com/GNOME/mutter/blob/gnome-50/src/compositor/plugins/default.c#L714
     *
     * The caller is responsible for checking {@link ExtensionSettings.get_animate_windows()}
     * to decide whether to call this function.
     */
    private start(window: MutterWindow, actor: Meta.WindowActor, movement: Mtk.Rectangle) {
        const old_animation = this._popAnimation(actor);
        // Reuse the last clone if it exists, or create one later. Must be destroyed if we return early.
        let actor_clone = old_animation?.actor_clone;
        let actor_clone_unused = true;

        try {
            if (!actor.visible || actor.opacity === 0 || !actor.get_stage()) return;
            if (window.meta.fullscreen || window.is_maximized()) return;

            const parent = actor.get_parent();
            if (!parent) return;

            const frame = window.meta.get_frame_rect();
            const [x, y] = actor.get_position();
            const [width, height] = actor.get_size();
            const target = {
                x: x + movement.x - frame.x,
                y: y + movement.y - frame.y,
                width: width + movement.width - frame.width,
                height: height + movement.height - frame.height,
            };
            if (width <= 0 || height <= 0 || target.width <= 0 || target.height <= 0) return;
            if (x === target.x && y === target.y && width === target.width && height === target.height) return;

            actor_clone_unused = false;
            if (!actor_clone) {
                // Create a static clone of the window to be animated.
                const content = actor.paint_to_content(null);
                if (!content) return;
                actor_clone = new Clutter.Actor();
                actor_clone.set_content(content);
                actor_clone.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
                parent.add_child(actor_clone);
            } else if (actor_clone.get_parent() !== parent) {
                actor_clone.get_parent()?.remove_child(actor_clone);
                parent.add_child(actor_clone);
            }
            actor_clone.set_position(x, y);
            actor_clone.set_size(width, height);
            actor_clone.set_opacity(actor.opacity);
            parent.set_child_above_sibling(actor_clone, actor);

            const animation: WindowAnimation = { actor_clone };
            this.animations.set(actor, animation);
            animation.destroy_signal = this.signals.connect_with(actor, () =>
                actor.connect('destroy', () => {
                    if (this.animations.get(actor) !== animation) return;
                    this.animations.delete(actor);
                    animation.actor_clone.remove_all_transitions();
                    animation.actor_clone.destroy();
                }),
            );

            actor.set_pivot_point(0, 0);
            actor.set_translation(x - target.x, y - target.y, 0);
            actor.set_scale(width / target.width, height / target.height);

            ease_named(
                actor,
                transitions.move,
                { scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0 },
                { duration: WINDOW_GEOMETRY_ANIMATION_DURATION, mode: Clutter.AnimationMode.LINEAR },
            );
            actor_clone.ease({
                ...target,
                opacity: 0,
                duration: WINDOW_GEOMETRY_ANIMATION_DURATION,
                mode: Clutter.AnimationMode.LINEAR,
                onComplete: () => this.stop(actor),
            });
        } finally {
            // Destroy unused actor_clone if we returned early
            if (actor_clone && actor_clone_unused) actor_clone.destroy();
        }
    }

    stop(actor: Meta.WindowActor) {
        const old_animation = this._popAnimation(actor);
        old_animation?.actor_clone.destroy();
    }

    stop_all() {
        for (const actor of this.animations.keys()) {
            this.stop(actor);
        }
        this.watched.clear();
        this.animated_by_gnome.clear();
        this.just_completed.clear();
        if (this.just_completed_idle !== null) {
            GLib.source_remove(this.just_completed_idle);
            this.just_completed_idle = null;
        }
    }

    /**
     * Stops and returns the currently running animation for `actor`
     * if one exists.
     *
     * This does not destroy the `actor_clone` since it may be reused.
     * The caller MUST destroy `actor_clone` if it is not needed.
     */
    private _popAnimation(actor: Meta.WindowActor): WindowAnimation | undefined {
        const animation = this.animations.get(actor);
        if (!animation) return;
        this.animations.delete(actor);

        if (animation.destroy_signal) {
            this.signals.disconnect(actor, animation.destroy_signal);
            animation.destroy_signal = undefined;
        }

        animation.actor_clone.remove_all_transitions();
        stop_named(actor, transitions.move);
        actor.set_translation(0, 0, 0);
        actor.set_scale(1, 1);
        actor.set_pivot_point(0, 0);

        return animation;
    }
}
