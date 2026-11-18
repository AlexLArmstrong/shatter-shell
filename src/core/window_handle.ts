import type { Rect } from './geom.js';

export interface WindowHandle<Id = number> {
    readonly entity: Id;
    frame(): Rect;
}
