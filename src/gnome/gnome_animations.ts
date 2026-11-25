import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

import type { Signals } from '../core/signals.js';
import type { ExtensionSettings } from '../settings.js';
import type { MutterWindow } from './mutter_window.js';

/**
 * GNOME's size change duration from
 * https://github.com/GNOME/mutter/blob/gnome-50/src/compositor/plugins/default.c#L54
 */
const WINDOW_GEOMETRY_ANIMATION_DURATION = 250;

const ANIMATE_AGAIN_DELAY = 500;

interface WindowAnimation {
    actor_clone: Clutter.Actor;
    destroy_signal?: SignalID;
}

/** A window whose movements aren't animated, as GNOME animates them itself */
interface Skip {
    timeout?: number;
    destroy_signal: SignalID;
}

/** Animates the movements of windows, except those that GNOME animates itself */
export class GnomeAnimations {
    constructor(
        private readonly signals: Signals<any>,
        private readonly timeouts: Set<number>,
        private readonly settings: ExtensionSettings,
    ) {}

    private readonly animations = new Map<Meta.WindowActor, WindowAnimation>();

    /**
     * The windows whose next movement isn't animated. Some window animations are already handled by
     * GNOME, such as fullscreening or opening a new window. Don't animate them ourselves.
     */
    private readonly skipped = new Map<Meta.WindowActor, Skip>();

    is_animated_by_gnome(actor: Meta.WindowActor): boolean {
        return this.skipped.has(actor);
    }

    animate_move(window: MutterWindow, actor: Meta.WindowActor, movement: Mtk.Rectangle) {
        if (this.skipped.has(actor)) {
            this.stop(actor);
            this.maybe_animate_next_movement(window, actor);
        } else if (!this.settings.get_animate_windows()) {
            this.stop(actor);
        } else {
            this.start(window, actor, movement);
        }
    }

    dont_animate_next_movement(actor: Meta.WindowActor) {
        const skip = this.skipped.get(actor);
        if (skip) {
            this.cancel_timeout(skip);
            return;
        }

        this.skipped.set(actor, {
            destroy_signal: this.signals.connect_with(actor, () =>
                actor.connect('destroy', () => {
                    this.signals.forget_source(actor);
                    this.animate_again(actor, false);
                }),
            ),
        });
    }

    /** Animates the window's movements again after a short delay, unless it's fullscreen or maximized */
    maybe_animate_next_movement(window: MutterWindow, actor: Meta.WindowActor) {
        const inhibit = window.meta.fullscreen || window.is_maximized();
        const skip = this.skipped.get(actor);
        if (!skip) {
            // No delay in disabling animations
            if (inhibit) this.dont_animate_next_movement(actor);
            return;
        }
        if (inhibit) return;

        // Uninhibit after a delay...

        // Clear an existing timeout before starting a new one
        this.cancel_timeout(skip);

        const timeout = GLib.timeout_add(GLib.PRIORITY_LOW, ANIMATE_AGAIN_DELAY, () => {
            this.timeouts.delete(timeout);
            skip.timeout = undefined;

            // Recheck in case the window changed
            if (!window.meta.fullscreen && !window.is_maximized()) this.animate_again(actor);
            return GLib.SOURCE_REMOVE;
        });
        skip.timeout = timeout;
        this.timeouts.add(timeout);
    }

    private cancel_timeout(skip: Skip) {
        if (skip.timeout === undefined) return;

        GLib.source_remove(skip.timeout);
        this.timeouts.delete(skip.timeout);
        skip.timeout = undefined;
    }

    /** Pass `disconnect` as false from the actor's own destroy handler */
    private animate_again(actor: Meta.WindowActor, disconnect = true) {
        const skip = this.skipped.get(actor);
        if (!skip) return;

        this.cancel_timeout(skip);
        if (disconnect) this.signals.disconnect(actor, skip.destroy_signal);
        this.skipped.delete(actor);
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

            actor.ease({
                scaleX: 1,
                scaleY: 1,
                translationX: 0,
                translationY: 0,
                duration: WINDOW_GEOMETRY_ANIMATION_DURATION,
                mode: Clutter.AnimationMode.LINEAR,
            });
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
        for (const actor of this.skipped.keys()) {
            this.animate_again(actor);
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
        actor.remove_all_transitions();
        actor.set_translation(0, 0, 0);
        actor.set_scale(1, 1);
        actor.set_pivot_point(0, 0);

        return animation;
    }
}
