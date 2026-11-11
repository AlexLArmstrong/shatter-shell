import Meta from 'gi://Meta';

import type { Rect } from './core/geom.js';
import type { Window } from './core/window.js';
import type { Ext } from './extension.js';

import * as mutter from './gnome/mutter_window.js';

/** Events handled by the extension's system. */
export type ExtEvent = CallbackEvent | WindowMove | CreateWindow | WindowEvent | GlobalEventMessage;

/** Event with generic callback */
interface CallbackEvent {
    tag: 'callback';
    callback: () => void;
    name?: string;
}

/** Event that moves a registered window */
interface WindowMove {
    tag: 'window_move';
    window: Window<mutter.MutterWindow>;
}

/** Event that registers a new window */
interface CreateWindow {
    tag: 'window_create';
    window: Meta.Window;
}

interface WindowEvent {
    tag: 'window_event';
    window: Window<mutter.MutterWindow>;
    event: WindowEventType;
}

interface GlobalEventMessage {
    tag: 'global';
    event: GlobalEvent;
}

export enum GlobalEvent {
    MonitorsChanged,
    OverviewShown,
    OverviewHidden,
}

/** The type of event triggered on a window */
export enum WindowEventType {
    Size,
    Workspace,
    Minimize,
    Maximize,
    Fullscreen,
}

export function global(event: GlobalEvent): GlobalEventMessage {
    return { tag: 'global', event };
}

export function window_move(ext: Ext, window: Window<mutter.MutterWindow>, rect: Rect): WindowMove {
    ext.movements.set(window.entity, rect);
    return { tag: 'window_move', window };
}

export function window_event(window: Window<mutter.MutterWindow>, event: WindowEventType): WindowEvent {
    return { tag: 'window_event', window, event };
}
