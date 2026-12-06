import Mtk from 'gi://Mtk';

import type { NodeLeaf } from '../tree/node.js';

export interface ShatterWindow {
    readonly id: number;

    leaf: NodeLeaf | null;

    frame(): Mtk.Rectangle;

    monitor_id(): number;

    workspace_id(): number;

    name(): string;

    title(): string;

    wm_class(): string | null;

    role(): string | null;

    size_limits(): SizeLimits;

    is_normal(): boolean;

    skips_taskbar(): boolean;

    is_transient(): boolean;

    is_maximized(): boolean;

    is_minimized(): boolean;
}

export interface SizeLimits {
    min: [number, number] | null;
    max: [number, number] | null;
}
