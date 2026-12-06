import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import type { ShatterWindow } from '../../core/windows/shatter_window.js';
import type { StackLookup } from './g_shatter_window.js';

/** How long a window takes to fade in or out, in milliseconds */
const FADE_DURATION = 150;

/**
 * Whether a window is drawn. These are the only methods that change the visibility or the opacity of
 * the window's actor, or fade between them, so that one set of rules applies to every change, and a
 * later decision always overrides an earlier one. Each does nothing if the window has no actor.
 */
export class GnomeVisibility {
    /**
     * Counts the decisions about whether the window is drawn, so that a fade can tell whether a later
     * one has superseded it.
     */
    private fade_id = 0;

    /** Whether the latest of those decisions hides the window, once its fade completes */
    private fade_hides = false;

    /** The handler that hides the window's actor again when mutter shows it while its stack hides it */
    private show_watcher: [Meta.WindowActor, SignalID] | null = null;

    constructor(
        private readonly meta: Meta.Window,
        private readonly window: ShatterWindow,
        private readonly stacks: StackLookup,
    ) {}

    private actor(): Meta.WindowActor | null {
        return this.meta.get_compositor_private<Meta.WindowActor | null>();
    }

    /** Whether the window is an inactive tab of a stack, which hides it, as {@link StackLookup} says */
    hidden_by_stack(): boolean {
        return this.stacks.tabs_of(this.window)?.hides ?? false;
    }

    /**
     * Shows the window if it may be shown and no stack hides it, and hides it otherwise. Call this
     * whenever that may have changed, such as when the window joins or leaves a stack, or its stack
     * shows another window. It fades, unless `animate` is false.
     */
    update(animate: boolean = true) {
        if (this.hidden_by_stack()) {
            this.watch_shows();
            if (animate) this.fade_out();
            else this.hide_now();
        } else if (animate) {
            this.fade_in();
        } else {
            this.show_now();
        }
    }

    /**
     * Mutter shows every window of a workspace on entering it, and a window that is unminimized, so
     * hide the window again straight away whenever that happens while a stack hides it.
     */
    private watch_shows() {
        const actor = this.actor();
        if (!actor || this.show_watcher?.[0] === actor) return;

        this.unwatch_shows();
        this.show_watcher = [
            actor,
            actor.connect('show', () => {
                if (this.hidden_by_stack()) this.hide_now();
            }),
        ];
    }

    /** Stops hiding the window again when mutter shows it, such as when the extension is disabled */
    unwatch_shows() {
        if (!this.show_watcher) return;

        const [actor, signal] = this.show_watcher;
        // A destroyed actor has already lost its signals
        if (this.actor() === actor) actor.disconnect(signal);
        this.show_watcher = null;
    }

    /** Records a new decision about whether the window is drawn, superseding any running fade */
    private next_fade(hides: boolean): number {
        this.fade_id += 1;
        this.fade_hides = hides;
        return this.fade_id;
    }

    /**
     * Whether the window may be shown. Mutter shows a window when its workspace becomes active, or
     * when it's unminimized, and one shown any sooner would be drawn where it can't be used.
     */
    can_show(): boolean {
        if (this.meta.minimized) return false;
        return this.meta.located_on_workspace(global.workspace_manager.get_active_workspace());
    }

    /** Fades the window in, unless it may not be shown yet */
    fade_in() {
        const actor = this.actor();
        if (!actor) return;

        if (!this.can_show()) {
            // Still cancel a pending fade-out, so that the window is shown along with its workspace
            this.restore_opacity();
            return;
        }

        this.next_fade(false);

        if (actor.visible && actor.opacity >= 255) {
            // A fade-out that has only just started still reads as fully opaque. Stop it.
            actor.remove_transition('opacity');
            actor.opacity = 255;
            return;
        }

        actor.remove_all_transitions();
        if (!actor.visible) actor.opacity = 0;
        actor.show();
        actor.ease({
            opacity: 255,
            duration: FADE_DURATION * (1 - actor.opacity / 255),
            mode: Clutter.AnimationMode.EASE_OUT_QUART,
        });
    }

    /** Fades the window out, then hides it, unless something else has been decided by then */
    fade_out() {
        const actor = this.actor();
        if (!actor) return;
        const id = this.next_fade(true);
        if (!actor.visible) return;

        actor.remove_all_transitions();
        actor.ease({
            opacity: 0,
            duration: FADE_DURATION * (actor.opacity / 255),
            mode: Clutter.AnimationMode.EASE_IN_QUART,
            onComplete: () => {
                if (this.fade_id !== id) return;
                actor.hide();
                actor.opacity = 255;
            },
        });
    }

    /** Shows the window straight away, unless it may not be shown yet */
    show_now() {
        const actor = this.actor();
        if (!actor) return;

        this.next_fade(false);
        actor.remove_all_transitions();
        actor.opacity = 255;
        if (this.can_show()) actor.show();
    }

    hide_now() {
        const actor = this.actor();
        if (!actor) return;

        this.next_fade(true);
        actor.remove_all_transitions();
        actor.hide();
        actor.opacity = 255;
    }

    /** Stops any fade and makes the window opaque, without changing whether it's shown */
    restore_opacity() {
        const actor = this.actor();
        if (!actor) return;

        this.next_fade(false);
        actor.remove_transition('opacity');
        actor.opacity = 255;
    }

    /**
     * Stops every transition on the window, such as before moving it, and applies the outcome that a
     * fade cut short would have had, rather than leaving the window half transparent. This goes by
     * the latest decision rather than the opacity, as a fade-out that has just started is still opaque.
     */
    settle() {
        const actor = this.actor();
        if (!actor) return;

        actor.remove_all_transitions();

        if (this.fade_hides) {
            if (actor.visible) this.hide_now();
        } else if (actor.opacity < 255) {
            this.restore_opacity();
        }
    }
}
