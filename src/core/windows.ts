import type { Window } from './window.js';
import type { WindowHandle } from './window_handle.js';

/** What kind of window the display server says a window is */
export enum WindowKind {
    Normal,
    Dialog,
    ModalDialog,
    /** Menus, tooltips, docks, the desktop and the like */
    Other,
}

/**
 * The windows that the extension manages, by id, and the rules for them as a whole.
 *
 * @typeParam H The windows' handle, which the extension's GNOME code reaches through
 */
export class Windows<H extends WindowHandle = WindowHandle> {
    private readonly all = new Map<number, Window<H>>();

    /** Whether windows of this kind are managed: normal windows and dialogs */
    static admits(kind: WindowKind): boolean {
        return kind !== WindowKind.Other;
    }

    get size(): number {
        return this.all.size;
    }

    get(id: number): Window<H> | undefined {
        return this.all.get(id);
    }

    has(id: number): boolean {
        return this.all.has(id);
    }

    values(): MapIterator<Window<H>> {
        return this.all.values();
    }

    entries(): MapIterator<[number, Window<H>]> {
        return this.all.entries();
    }

    add(window: Window<H>) {
        this.all.set(window.entity, window);
    }

    /** Forgets a window, and says whether it was known */
    delete(id: number): boolean {
        return this.all.delete(id);
    }
}
