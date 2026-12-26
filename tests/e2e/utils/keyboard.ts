// oxlint-disable no-await-in-loop

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import { create_virtual_device } from './input.js';
import { ExtensionSettings } from './settings.js';

const MODIFIERS: Record<string, number> = {
    Super: Clutter.KEY_Super_L,
    Shift: Clutter.KEY_Shift_L,
    Primary: Clutter.KEY_Control_L,
    Control: Clutter.KEY_Control_L,
    Alt: Clutter.KEY_Alt_L,
};

const keyboard = create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

export async function hold(key: number) {
    keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
}

export async function release(key: number) {
    keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
    await Scripting.sleep(30);
}

/** Presses keys together, as in `tap(Clutter.KEY_Super_L, Clutter.KEY_m)`. */
export async function tap(...keys: number[]) {
    for (const key of keys) await hold(key);
    for (const key of keys.toReversed()) await release(key);
    await Scripting.waitLeisure();
}

/** Turns a shortcut such as `<Super>Left` into its keys. */
function parse(shortcut: string): number[] {
    const modifiers = [...shortcut.matchAll(/<(\w+)>/g)].map(([, name]) => MODIFIERS[name!]);
    const name = `KEY_${shortcut.replace(/<\w+>/g, '')}`;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const keys = [...modifiers, (Clutter as unknown as Record<string, number>)[name]];
    if (!keys.every(key => key !== undefined)) throw new Error(`Unknown shortcut: ${shortcut}`);
    return keys;
}

/** Presses the shortcut that a setting contains, by default one of the extension's. */
export async function press(setting: string, settings: Gio.Settings = new ExtensionSettings().ext) {
    const [shortcut] = settings.get_strv(setting);
    if (!shortcut) throw new Error(`${setting} has no shortcut`);

    await tap(...parse(shortcut));
}

/** Presses a shortcut for windows that GNOME itself defines. */
export function press_gnome(setting: string) {
    return press(setting, new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.keybindings' }));
}
