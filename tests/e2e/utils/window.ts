import type Mtk from 'gi://Mtk';

import Meta from 'gi://Meta';

import type { Color } from './drawing.js';

import { find_actors, has_style_class, tabs_of } from './actors.js';
import { record_event } from './recorder.js';
import { tile_of } from './rules.js';

/** A window that a test has opened. */
export class TestWindow {
    constructor(
        /** What the test calls the window. */
        readonly name: string,
        readonly meta: Meta.Window,
        /** Is null if the window belongs to another app than the tests'. */
        readonly color: Color | null,
    ) {}

    get frame(): Mtk.Rectangle {
        return this.meta.get_frame_rect();
    }

    // These are the same as Mutter's, but the video says what happens

    minimize() {
        record_event({ type: 'step', text: `Minimize “${this.name}”` });
        this.meta.minimize();
    }

    unminimize() {
        record_event({ type: 'step', text: `Restore “${this.name}”` });
        this.meta.unminimize();
    }

    maximize() {
        record_event({ type: 'step', text: `Maximize “${this.name}”` });
        this.meta.maximize();
    }

    unmaximize() {
        record_event({ type: 'step', text: `Restore “${this.name}”` });
        this.meta.unmaximize();
    }

    make_fullscreen() {
        record_event({ type: 'step', text: `Make “${this.name}” fullscreen` });
        this.meta.make_fullscreen();
    }

    unmake_fullscreen() {
        record_event({ type: 'step', text: `End fullscreen of “${this.name}”` });
        this.meta.unmake_fullscreen();
    }

    send_to_workspace(index: number) {
        record_event({ type: 'step', text: `Send “${this.name}” to workspace ${index}` });
        this.meta.change_workspace_by_index(index, false);
    }

    /** The place it takes, with its tab bar and half of the gaps around it. */
    get tile(): Mtk.Rectangle {
        return tile_of(this);
    }

    get monitor(): number {
        return this.meta.get_monitor();
    }

    get workspace(): number {
        return this.meta.get_workspace().index();
    }

    get focused(): boolean {
        return this.meta.has_focus();
    }

    get visible(): boolean {
        const actor = this.meta.get_compositor_private<Meta.WindowActor>();
        return actor.visible && actor.opacity > 0;
    }

    get covers_monitor(): boolean {
        return this.meta.is_fullscreen() || this.meta.is_maximized();
    }

    get has_active_hint(): boolean {
        const actor = this.meta.get_compositor_private<Meta.WindowActor>();
        return find_actors(child => has_style_class(child, 'shatter-shell-active-hint'), actor).length > 0;
    }

    /** How many tabs are drawn above the window, which is 0 if it isn't in a stack. */
    get tabs(): number {
        return tabs_of(this).length;
    }

    placement(): Placement {
        const { workspace, visible, focused, frame } = this;
        return { workspace, visible, focused, frame };
    }

    get summary(): string {
        return `${this.name} (${describe(this.placement())})`;
    }
}

export interface Placement {
    workspace: number;
    visible: boolean;
    focused: boolean;
    frame: Mtk.Rectangle;
}

export function describe({ workspace, visible, focused, frame }: Placement): string {
    const state = `${visible ? 'visible' : 'hidden'}${focused ? ', focused' : ''}`;
    return `${frame.x},${frame.y} ${frame.width}x${frame.height} on workspace ${workspace}, ${state}`;
}
