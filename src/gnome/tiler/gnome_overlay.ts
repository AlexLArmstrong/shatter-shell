import St from 'gi://St';

import type { Rect } from '../../core/geometry/geom.js';

/**
 * The overlay that shows where a window goes: where a grabbed window would be dropped, or where the
 * keyboard's tiling mode puts the focused window
 */
export class GnomeOverlay {
    readonly actor = new St.BoxLayout({ style_class: 'shatter-shell-overlay', visible: false });

    /** Whether it's shown */
    get visible(): boolean {
        return this.actor.visible;
    }

    /** Where it is */
    area(): Rect {
        const { x, y, width, height } = this.actor;
        return { x, y, width, height };
    }

    /** Moves it to `rect`, whether it's shown or not */
    place(rect: Rect) {
        this.actor.x = rect.x;
        this.actor.y = rect.y;
        this.actor.width = rect.width;
        this.actor.height = rect.height;
    }

    show() {
        this.actor.visible = true;
    }

    hide() {
        this.actor.visible = false;
    }
}
