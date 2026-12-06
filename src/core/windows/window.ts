import Mtk from 'gi://Mtk';

import type { ShatterWindow } from './shatter_window.js';

export class Window<H extends ShatterWindow = ShatterWindow> {
    floating: boolean = false;

    force_tile: boolean = false;

    blocked: boolean = false;

    prev_rect: Mtk.Rectangle | null = null;

    constructor(readonly handle: H) {}

    get id(): number {
        return this.handle.id;
    }

    toggle_floating(was_tilable: boolean): 'untile' | 'tile' {
        if (was_tilable) {
            this.force_tile = false;
            this.floating = true;
            return 'untile';
        }

        this.floating = false;
        this.force_tile = true;
        return 'tile';
    }

    app_class(): string | null {
        const wm_class = this.handle.wm_class();
        if (wm_class === null) return null;

        const app = wm_class.length ? wm_class : this.handle.name();
        return app.length ? app : null;
    }

    is_tilable(rules: TilingRules): boolean {
        if (this.force_tile) return true;
        if (this.floating) return false;

        const handle = this.handle;

        if (handle.role() === 'quake') return false;

        const { min, max } = handle.size_limits();

        if (min && max) {
            const allows_resize = max[0] > min[0] && max[1] > min[1];
            if (!allows_resize) return false;
        }

        if (min) {
            const [width, height] = rules.oversized();
            if ((width > 0 && min[0] > width) || (height > 0 && min[1] > height)) return false;
        }

        let wm_class = handle.wm_class();
        if (wm_class !== null && !wm_class.trim().length) {
            wm_class = handle.name();
        }

        return (
            handle.is_normal()
            && !handle.skips_taskbar()
            && !handle.is_transient()
            && wm_class !== null
            && !rules.shall_float(wm_class, handle.title())
        );
    }
}

export interface TilingRules {
    oversized(): [number, number];

    shall_float(wm_class: string, title: string): boolean;
}
