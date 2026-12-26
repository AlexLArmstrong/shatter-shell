// oxlint-disable no-await-in-loop

import type Mtk from 'gi://Mtk';

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Direction, Input } from './input.js';
import type { TestWindow } from './window.js';

import { create_virtual_device } from './input.js';
import { record_event } from './recorder.js';
import { ExtensionSettings } from './settings.js';
import { happens, wait_until } from './wait.js';

const MODIFIERS: Record<string, number> = {
    Super: Clutter.KEY_Super_L,
    Shift: Clutter.KEY_Shift_L,
    Primary: Clutter.KEY_Control_L,
    Control: Clutter.KEY_Control_L,
    Alt: Clutter.KEY_Alt_L,
};

const KEY_NAMES: Record<string, string> = {
    Super_L: 'Super',
    Shift_L: 'Shift',
    Control_L: 'Ctrl',
    Alt_L: 'Alt',
    Left: '←',
    Right: '→',
    Up: '↑',
    Down: '↓',
    Return: 'Enter',
    Escape: 'Esc',
    space: 'Space',
};

const keyboard = create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

const held: number[] = [];

function name_of(key: number): string {
    const name = Clutter.keyval_name(key) ?? `${key}`;
    return KEY_NAMES[name] ?? (name.length === 1 ? name.toUpperCase() : name);
}

export async function hold(key: number) {
    held.push(key);
    record_event({ type: 'keys', keys: held.map(name_of) });
    keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
    await Scripting.sleep(30);
}

export async function release(key: number) {
    held.splice(held.indexOf(key), 1);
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
    record_event({ type: 'step', text: `Shortcut “${setting.replaceAll('-', ' ')}”` });
    const [shortcut] = settings.get_strv(setting);
    if (!shortcut) throw new Error(`${setting} has no shortcut`);

    await tap(...parse(shortcut));
}

/** Presses a shortcut for windows that GNOME itself defines. */
export function press_gnome(setting: string) {
    return press(setting, new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.keybindings' }));
}

function direction_to(from: Mtk.Rectangle, to: Mtk.Rectangle): Direction | null {
    if (from.equal(to)) return null;
    const x = to.x + to.width / 2 - (from.x + from.width / 2);
    const y = to.y + to.height / 2 - (from.y + from.height / 2);
    if (Math.abs(x) > Math.abs(y)) return x < 0 ? 'left' : 'right';
    return y < 0 ? 'up' : 'down';
}

export class KeyboardInput implements Input {
    async focus(window: TestWindow) {
        record_event({ type: 'step', text: `Focus “${window.name}” with the keyboard` });
        const { display } = global;
        // Tabs have the same frame, so finding one can take both directions
        for (const along_tabs of ['left', 'right'] as const) {
            for (let i = 0; i < 5 && !window.focused; i += 1) {
                const before = display.focus_window;
                if (!before) throw new Error('No window has the focus');
                await press(`focus-${direction_to(before.get_frame_rect(), window.frame) ?? along_tabs}`);
                if (!(await happens(() => display.focus_window !== before, 1000))) break;
            }
        }
        if (!window.focused) throw new Error(`Couldn't focus ${window.summary} with the keyboard`);
    }

    async move(window: TestWindow, direction: Direction) {
        record_event({ type: 'step', text: `Move “${window.name}” ${direction} with the keyboard` });
        await this.focus(window);
        await press('tile-enter');
        const { x, y } = window.frame;
        await press(`tile-move-${direction}`);
        // Leaving adjustment mode discards a move that hasn't happened yet
        await wait_until(() => window.frame.x !== x || window.frame.y !== y, `${window.name} to move`);
        await press('tile-accept');
    }

    async stack(window: TestWindow, onto: TestWindow) {
        record_event({ type: 'step', text: `Stack “${window.name}” onto “${onto.name}” with the keyboard` });
        await this.focus(onto);
        await press('toggle-stacking-global');
        const direction = direction_to(window.frame, onto.frame);
        if (!direction) throw new Error(`${window.summary} isn't next to ${onto.summary}`);
        await this.move(window, direction);
    }
}
