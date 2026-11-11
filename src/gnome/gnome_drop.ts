import type Mtk from 'gi://Mtk';

import type { MoveByCursor } from '../core/forest.js';
import type { Rect } from '../core/geom.js';
import type { Window } from '../core/window.js';
import type { Windows } from '../core/windows.js';
import type { ExtensionSettings } from '../settings.js';
import type { GnomeForest } from './gnome_forest.js';
import type { GnomeWindows } from './gnome_windows.js';
import type { MutterDesktop } from './mutter_desktop.js';
import type { MutterWindow } from './mutter_window.js';

import { Direction, drop_action, drop_placement, drop_target, swaps } from '../core/placement.js';

/**
 * Where a tiled window that the user dropped goes, as placement decides from what's under the pointer:
 * onto a window, beside it or into a stack with it, into a new tree, or into the tree of the workspace
 */
export class GnomeDrop {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly desktop: MutterDesktop,
        private readonly windows: Windows<MutterWindow>,
        private readonly gnome_windows: GnomeWindows,
    ) {}

    /** Performed when a window that has been dropped is destined to be tiled
     *
     * ## Implementation Notes
     *
     * - If the window is dropped onto a window, tile onto it
     * - If no window is present, tile onto the monitor
     */
    on_drop(gnome_forest: GnomeForest, win: Window<MutterWindow>, via_overview: boolean = false) {
        const [cursor, monitor] = this.desktop.pointer();
        const workspace = this.desktop.active_workspace();

        let under_pointer: Window<MutterWindow> | null = null;
        for (const found of this.gnome_windows.windows_at_pointer(cursor, monitor, workspace)) {
            if (found !== win && gnome_forest.forest.is_tiled(found.entity)) {
                under_pointer = found;
                break;
            }
        }

        const sibling = gnome_forest.forest.sibling_of(win.entity);
        const { target, retile } = drop_target({
            via_overview: via_overview && !win.handle.rect().contains_rect(cursor),
            tiled: gnome_forest.forest.is_tiled(win.entity),
            under_pointer,
            sibling: sibling === null ? null : (this.windows.get(sibling) ?? null),
            windowless: gnome_forest.largest_on_workspace(monitor, workspace) === null,
        });

        const branch = gnome_forest.forest.branch_of(win.entity);
        if (retile && branch) gnome_forest.tile(branch, branch.area);

        switch (target.kind) {
            case 'none':
                return;
            case 'new_tree':
                gnome_forest.detach_window(win.entity);
                gnome_forest.attach_to_monitor(win, [monitor, workspace]);
                return;
            case 'onto':
                this.place_or_stack(gnome_forest, win, target.window, cursor);
                return;
            case 'workspace': {
                gnome_forest.detach_window(win.entity);
                const onto = gnome_forest.largest_on_workspace(monitor, workspace);
                if (onto) {
                    gnome_forest.attach_to_window(onto, win, { auto: 0 });
                } else {
                    gnome_forest.attach_to_monitor(win, [monitor, workspace]);
                }
                return;
            }
        }
    }

    /** Puts a window that was dropped onto `attach_to` where the drop says, beside it or in a stack */
    place_or_stack(
        gnome_forest: GnomeForest,
        win: Window<MutterWindow>,
        attach_to: Window<MutterWindow>,
        cursor: Mtk.Rectangle,
    ): boolean {
        const branch = gnome_forest.forest.branch_of(attach_to.entity);
        if (!branch) return true;

        const sibling = gnome_forest.forest.siblings(win.entity, attach_to.entity) !== null;
        const win_stack = gnome_forest.forest.stack_of(win.entity)?.[1].inner ?? null;

        // Beside its sibling, a window that isn't stacked takes a side of their branch
        const area: Rect = win_stack === null && sibling ? branch.area : attach_to.handle.meta.get_frame_rect();
        const placement = drop_placement(area, [cursor.x, cursor.y], this.settings.get_stacking_with_mouse());
        const stack = gnome_forest.forest.stack_of(attach_to.entity);

        const action = drop_action({
            placement,
            target_stacked: stack !== null,
            same_stack: win_stack !== null && win_stack === stack?.[1].inner,
            in_stack: win_stack !== null,
            sibling,
            lone_tree: branch.is_toplevel && branch.right === null,
        });

        const turn = (placement: MoveByCursor, direction: Direction) => {
            branch.set_orientation(placement.orientation);
            if (swaps(branch.left.is_window(win.entity), direction)) branch.swap_sides();
            gnome_forest.tile(branch, branch.area);
        };

        switch (action.kind) {
            case 'move_from_stack':
                if (stack) gnome_forest.move_from_stack(stack, win, action.direction, true);
                return true;
            case 'move_alongside_stack':
                if (stack) gnome_forest.move_alongside_stack(stack, win, action.direction);
                return true;
            case 'swap':
                turn(action.placement, action.direction);
                return true;
            case 'attach_and_swap':
                gnome_forest.detach_window(win.entity);
                gnome_forest.attach_to_window(attach_to, win, action.placement);
                turn(action.placement, action.direction);
                return true;
            case 'retile':
                gnome_forest.tile(branch, branch.area);
                return true;
            case 'stack':
                if (stack === null) gnome_forest.create_stack(attach_to);
                gnome_forest.detach_window(win.entity);
                return gnome_forest.attach_to_window(attach_to, win, { auto: 0 });
            case 'attach':
                gnome_forest.detach_window(win.entity);
                return gnome_forest.attach_to_window(attach_to, win, action.placement);
        }
    }
}
