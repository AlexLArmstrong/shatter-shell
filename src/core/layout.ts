import type Mtk from 'gi://Mtk';

import type { Fork } from './fork.js';
import type { NodeLeaf } from './node.js';

export interface Layout {
    readonly gap_inner: number;

    readonly gap_inner_half: number;

    tab_height(): number;

    manually_moved(): boolean;

    place(window: WindowID, parent: Fork, rect: Mtk.Rectangle): void;

    restack(leaf: NodeLeaf, parent: Fork): void;
}

export type LayoutSource = Omit<Layout, 'place' | 'restack'>;
