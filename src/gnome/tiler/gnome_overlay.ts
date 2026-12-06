import Mtk from 'gi://Mtk';
import St from 'gi://St';

export class GnomeOverlay {
    readonly actor = new St.BoxLayout({ style_class: 'shatter-shell-overlay', visible: false });

    get visible(): boolean {
        return this.actor.visible;
    }

    area(): Mtk.Rectangle {
        const { x, y, width, height } = this.actor;
        return new Mtk.Rectangle({ x, y, width, height });
    }

    place(rect: Mtk.Rectangle) {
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
