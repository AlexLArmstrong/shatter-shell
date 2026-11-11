/** Where the mouse pointer is, and putting it on a window as the focus follows the keyboard */

import type Meta from 'gi://Meta';

import type { ExtensionSettings } from '../settings/settings.js';

import * as lib from '../common/lib.js';
import * as focus from '../settings/focus_position.js';

export function pointer_in_work_area(): boolean {
    const cursor = lib.cursor_rect();
    const indice = global.display.get_current_monitor();
    const mon = global.display.get_workspace_manager().get_active_workspace().get_work_area_for_monitor(indice);
    return cursor.overlap(mon);
}

export function place_pointer_on(settings: ExtensionSettings, win: Meta.Window) {
    const rect = win.get_frame_rect();
    let x = rect.x;
    let y = rect.y;

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const keys = Object.keys(focus.FocusPosition) as (keyof typeof focus.FocusPosition)[];
    const key = keys[settings.get_mouse_cursor_focus_location()]!;
    const pointer_position_ = focus.FocusPosition[key];

    switch (pointer_position_) {
        case focus.FocusPosition.TopLeft:
            x += 8;
            y += 8;
            break;
        case focus.FocusPosition.BottomLeft:
            x += 8;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.TopRight:
            x += rect.width - 16;
            y += 8;
            break;
        case focus.FocusPosition.BottomRight:
            x += rect.width - 16;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.Center:
            x += rect.width / 2 + 8;
            y += rect.height / 2 + 8;
            break;
        default:
            x += 8;
            y += 8;
    }

    global.stage.get_context().get_backend().get_default_seat().warp_pointer(x, y);
}

export function pointer_already_on_window(meta: Meta.Window): boolean {
    const cursor = lib.cursor_rect();

    return cursor.overlap(meta.get_frame_rect());
}
