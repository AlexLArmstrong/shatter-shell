import type { Rect } from '../src/core/geom.js';
import type { SizeLimits, WindowHandle } from '../src/core/window_handle.js';

/** A window for tests: a normal, resizable window of class 'App', whose fields a test can change */
export class FakeWindow implements WindowHandle {
    stack: number | null = null;
    app_name = 'App';
    window_title = 'Title';
    window_class: string | null = 'App';
    window_role: string | null = null;
    limits: SizeLimits = { min: [100, 100], max: null };
    normal = true;
    skips = false;
    transient = false;
    maximized = false;
    minimized = false;
    monitor = 0;
    workspace = 0;

    constructor(
        readonly entity: number,
        public frame: Rect = { x: 0, y: 0, width: 100, height: 100 },
    ) {}

    rect(): Rect {
        return { ...this.frame };
    }

    monitor_id() {
        return this.monitor;
    }

    workspace_id() {
        return this.workspace;
    }

    name() {
        return this.app_name;
    }

    title() {
        return this.window_title;
    }

    wm_class() {
        return this.window_class;
    }

    role() {
        return this.window_role;
    }

    size_limits() {
        return this.limits;
    }

    is_normal() {
        return this.normal;
    }

    skips_taskbar() {
        return this.skips;
    }

    is_transient() {
        return this.transient;
    }

    is_maximized() {
        return this.maximized;
    }

    is_minimized() {
        return this.minimized;
    }
}
