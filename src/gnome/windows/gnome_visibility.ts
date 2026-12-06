import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import type { ShatterWindow } from '../../core/windows/shatter_window.js';
import type { StackLookup } from './g_shatter_window.js';

const FADE_DURATION = 150;

export class GnomeVisibility {
    private fade_id = 0;

    private fade_hides = false;

    private show_watcher: [Meta.WindowActor, SignalID] | null = null;

    constructor(
        private readonly meta: Meta.Window,
        private readonly window: ShatterWindow,
        private readonly stacks: StackLookup,
    ) {}

    private actor(): Meta.WindowActor | null {
        return this.meta.get_compositor_private<Meta.WindowActor | null>();
    }

    hidden_by_stack(): boolean {
        return this.stacks.tabs_of(this.window)?.hides ?? false;
    }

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

    unwatch_shows() {
        if (!this.show_watcher) return;

        const [actor, signal] = this.show_watcher;
        if (this.actor() === actor) actor.disconnect(signal);
        this.show_watcher = null;
    }

    private next_fade(hides: boolean): number {
        this.fade_id += 1;
        this.fade_hides = hides;
        return this.fade_id;
    }

    can_show(): boolean {
        if (this.meta.minimized) return false;
        return this.meta.located_on_workspace(global.workspace_manager.get_active_workspace());
    }

    fade_in() {
        const actor = this.actor();
        if (!actor) return;

        if (!this.can_show()) {
            this.restore_opacity();
            return;
        }

        this.next_fade(false);

        if (actor.visible && actor.opacity >= 255) {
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

    restore_opacity() {
        const actor = this.actor();
        if (!actor) return;

        this.next_fade(false);
        actor.remove_transition('opacity');
        actor.opacity = 255;
    }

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
