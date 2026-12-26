// oxlint-disable no-await-in-loop

import type MetaTest from 'gi://MetaTest';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Input } from './input.js';

import { center } from './actors.js';
import { App } from './app.js';
import { type Color, drawing_problems, pick_color } from './drawing.js';
import { KeyboardInput, press } from './keyboard.js';
import { configure_monitors, plug_in_monitor } from './monitors.js';
import { MouseInput, move_pointer } from './mouse.js';
import { wait_until_idle } from './pending.js';
import { record_event } from './recorder.js';
import { find_ghosts, tiling_problems } from './rules.js';
import { ExtensionSettings } from './settings.js';
import { TouchInput } from './touch.js';
import { wait_until } from './wait.js';
import { TestWindow } from './window.js';

export interface MonitorSize {
    width: number;
    height: number;
}

export type Rotation = 0 | 90 | 180 | 270;

/** Milliseconds between two steps that race with each other. */
const RACE_DELAYS = [0, 20, 50, 100, 200, 400];

/**
 * What a test can do and see.
 *
 * The methods wait for their own effect, so that tests don't have to sleep. They always work the same way. To test an
 * input, use `user` instead.
 */
export class Desktop {
    /** The windows that the test has opened and not closed, oldest first. */
    readonly windows: TestWindow[] = [];
    readonly problems: string[] = [];

    readonly keyboard = new KeyboardInput();
    readonly mouse = new MouseInput();
    readonly touch = new TouchInput();
    readonly settings = new ExtensionSettings();

    private readonly monitors: MetaTest.TestMonitor[] = [];
    /** What the test has changed, to restore it afterwards. */
    private readonly old_settings: { settings: Gio.Settings; key: string; value: GLib.Variant | null }[] = [];
    /** Opens all windows that don't need an app of their own. */
    private app: App | null = null;
    private readonly other_apps: App[] = [];
    private race_delay: number | null = null;

    /** Does things with the input that is being tested, which is the keyboard by default. */
    readonly user: Input;

    constructor(input: string | null) {
        this.user = input === 'mouse' ? this.mouse : input === 'touch' ? this.touch : this.keyboard;
    }

    /** Records a problem, which fails the test once it has finished. */
    report(problem: string) {
        const text = this.race_delay === null ? problem : `after ${this.race_delay} ms: ${problem}`;
        if (!this.problems.includes(text)) this.problems.push(text);
    }

    expect(condition: boolean, problem: string) {
        if (!condition) this.report(problem);
    }

    expect_frame(window: TestWindow, x: number, y: number, width: number, height: number) {
        const matches = window.frame.equal(new Mtk.Rectangle({ x, y, width, height }));
        this.expect(matches, `Expected ${window.summary} at ${x},${y} ${width}x${height}`);
    }

    /** Checks which part of the screen a window takes. The gaps around it count too, so that they don't matter here. */
    expect_tile(window: TestWindow, x: number, y: number, width: number, height: number) {
        const matches = window.tile.equal(new Mtk.Rectangle({ x, y, width, height }));
        this.expect(matches, `Expected ${window.summary} to take ${x},${y} ${width}x${height}`);
    }

    /** Checks that the windows are the tabs of one stack. */
    expect_stack(...windows: TestWindow[]) {
        const [first, ...others] = windows;
        const same_frame = others.every(window => window.frame.equal(first!.frame));
        const one_visible = windows.filter(window => window.visible).length === 1;
        this.expect(
            same_frame && one_visible,
            `Expected one stack: ${windows.map(window => window.summary).join(', ')}`,
        );
    }

    /** Checks that the windows, all on the same monitor and workspace, are tiled there. */
    expect_tiled(...windows: TestWindow[]) {
        const [first] = windows;
        for (const window of windows) {
            const together = window.workspace === first!.workspace && window.monitor === first!.monitor;
            this.expect(together, `Isn't on the workspace and monitor of ${first!.name}: ${window.summary}`);
        }
        for (const problem of tiling_problems(windows, first!.monitor)) this.report(problem);
    }

    /** Checks that all windows on the current workspace are tiled, if none of them floats or is maximized. */
    expect_everything_tiled() {
        const active = global.workspace_manager.get_active_workspace_index();
        for (const { index } of Main.layoutManager.monitors) {
            const windows = this.windows.filter(
                window => window.monitor === index && window.workspace === active && !window.meta.minimized,
            );
            if (windows.length === 0) continue;
            for (const problem of tiling_problems(windows, index)) this.report(problem);
        }
    }

    describe(): string {
        return this.windows.map(window => window.summary).join('\n');
    }

    /** Waits until nothing is going to change any more. */
    wait_until_idle(): Promise<void> {
        const apps = this.app ? [this.app, ...this.other_apps] : this.other_apps;
        return wait_until_idle(
            () => this.describe(),
            async () => {
                await Promise.all(apps.map(app => app.sync()));
            },
        );
    }

    /** Waits until nothing is going to change any more, and checks that exactly the right windows are drawn. */
    async settle() {
        await this.wait_until_idle();
        for (const ghost of find_ghosts(this.windows)) this.report(ghost);

        if ((await drawing_problems(this.windows)).length === 0) return;
        // GNOME covers windows for a moment, such as when it shows which workspace is active
        await Scripting.sleep(1000);
        for (const problem of await drawing_problems(this.windows)) this.report(problem);
    }

    /** Waits until the action has changed something, and for that to settle. */
    async rearrange(action: () => Promise<void>) {
        const before = this.describe();
        await action();
        await wait_until(() => this.describe() !== before, `a change to the layout:\n${before}`);
        await this.settle();
    }

    /**
     * Repeats steps that race with each other, with a different `pause` each time.
     *
     * The steps have to end the way they started.
     */
    async race(steps: (pause: () => Promise<void>) => Promise<void>) {
        for (const delay of RACE_DELAYS) {
            this.race_delay = delay;
            await steps(async () => {
                if (delay > 0) await Scripting.sleep(delay);
            });
            await this.settle();
        }
        this.race_delay = null;
    }

    /** A color that no window has yet. */
    pick_color(): Color {
        return pick_color(this.windows.map(window => window.color));
    }

    /** Keeps track of the next window that opens. */
    expect_window(name: string, color: Color | null = null) {
        const id = global.display.connect('window-created', (_, meta) => {
            global.display.disconnect(id);
            const window = new TestWindow(name, meta, color);
            this.windows.push(window);
            meta.connect('unmanaging', () => this.windows.splice(this.windows.indexOf(window), 1));
        });
    }

    /** Opens a window without waiting for it to be tiled. */
    async create_window(name: string): Promise<TestWindow> {
        this.app ??= new App('org.example.Windows');
        return this.open_window_of(this.app, name, name);
    }

    private async open_window_of(app: App, name: string, title: string, min_size = {}): Promise<TestWindow> {
        record_event({ type: 'step', text: `Open “${name}”` });
        const count = this.windows.length;
        const color = this.pick_color();
        this.expect_window(name, color);
        await app.open(title, color, min_size);
        await wait_until(() => this.windows.length > count, `the window of ${name}`);
        return this.windows.at(-1)!;
    }

    async open_window(name: string): Promise<TestWindow> {
        await this.rearrange(async () => {
            await this.create_window(name);
        });

        const window = this.windows.at(-1)!;
        await this.focus(window);
        return window;
    }

    /** Opens a window on the monitor that the pointer is on, like GNOME does. */
    async open_window_on(monitor: number, name: string): Promise<TestWindow> {
        await move_pointer(center(global.display.get_monitor_geometry(monitor)));
        const window = await this.open_window(name);
        this.expect(window.monitor === monitor, `Didn't open on monitor ${monitor}: ${window.summary}`);
        return window;
    }

    /** Opens a window of an app of its own, see `test_app.ts`. */
    async open_app(name: string, { id = 'org.example.Test', title = name, min_width = 0, min_height = 0 } = {}) {
        const app = new App(id);
        this.other_apps.push(app);
        const window = await this.open_window_of(app, name, title, { min_width, min_height });
        await this.settle();
        await this.focus(window);
        return { window, quit: () => app.quit() };
    }

    /** Opens windows as tabs of one new stack, the last one being active. */
    async open_stack(...names: [string, ...string[]]): Promise<TestWindow[]> {
        const [first, ...others] = names;
        const tabs = [await this.open_window(first)];
        await this.rearrange(() => press('toggle-stacking-global'));
        for (const name of others) tabs.push(await this.open_window(name));
        return tabs;
    }

    /** Presses keys in adjustment mode, as in `adjust(window, 'tile-move-left')`. */
    async adjust(window: TestWindow, ...shortcuts: string[]) {
        await this.focus(window);
        await press('tile-enter');
        for (const shortcut of shortcuts) {
            await press(shortcut);
            // Leaving adjustment mode discards a move that hasn't happened yet
            await this.wait_until_idle();
        }
        await press('tile-accept');
        await this.settle();
    }

    /** Changes settings of the extension until the end of the test, as in `configure({ 'active-hint': true })`. */
    configure(values: Record<string, unknown>) {
        this.change_settings(this.settings.ext, values);
    }

    /** Changes GNOME's settings until the end of the test. */
    configure_gnome(schema_id: string, values: Record<string, unknown>) {
        this.change_settings(new Gio.Settings({ schema_id }), values);
    }

    private change_settings(settings: Gio.Settings, values: Record<string, unknown>) {
        for (const [key, value] of Object.entries(values)) {
            record_event({ type: 'step', text: `Set ${key} to ${JSON.stringify(value)}` });
            this.old_settings.push({ settings, key, value: settings.get_user_value(key) });
            settings.set_value(key, new GLib.Variant(settings.get_value(key).get_type_string(), value));
        }
    }

    async close(window: TestWindow) {
        record_event({ type: 'step', text: `Close “${window.name}”` });
        window.meta.delete(global.get_current_time());
        await wait_until(() => !this.windows.includes(window), `${window.name} to be closed`);
    }

    async focus(window: TestWindow) {
        if (window.focused) return;
        record_event({ type: 'step', text: `Focus “${window.name}”` });
        window.meta.activate(global.get_current_time());
        await wait_until(() => window.focused, `${window.name} to get the focus`);
    }

    async switch_to_workspace(index: number) {
        record_event({ type: 'step', text: `Switch to workspace ${index}` });
        const workspace = global.workspace_manager.get_workspace_by_index(index);
        if (!workspace) throw new Error(`There is no workspace ${index}`);
        workspace.activate(global.get_current_time());
        await wait_until(() => workspace.active, `workspace ${index}`);
    }

    async lock() {
        record_event({ type: 'step', text: 'Lock the screen' });
        // The real lock screen needs GDM, but this is how it makes the shell disable extensions
        Main.sessionMode.pushMode('unlock-dialog');
        await wait_until(() => !Main.panel.statusArea['shatter-shell'], 'the extension to be disabled');
    }

    async unlock() {
        record_event({ type: 'step', text: 'Unlock the screen' });
        Main.sessionMode.popMode('unlock-dialog');
        await wait_until(() => !!Main.panel.statusArea['shatter-shell'], 'the extension to be enabled');
    }

    plug_in_monitor(width: number, height: number) {
        record_event({ type: 'step', text: `Plug in a monitor, ${width}×${height}` });
        this.monitors.push(plug_in_monitor(width, height));
    }

    /** Plugs in a monitor to the right of the others, and waits until GNOME uses it. */
    async add_monitor(width: number, height: number) {
        this.plug_in_monitor(width, height);
        await this.wait_for_monitors();
    }

    /** Unplugs monitors at the same time, by default the one that was plugged in last. */
    async remove_monitors(...indices: number[]) {
        record_event({ type: 'step', text: 'Unplug a monitor' });
        const removed = indices.length > 0 ? indices.map(index => this.monitors[index]!) : this.monitors.slice(-1);
        for (const monitor of removed) {
            this.monitors.splice(this.monitors.indexOf(monitor), 1);
            monitor.destroy();
        }
        await this.wait_for_monitors();
    }

    private wait_for_monitors(): Promise<void> {
        const count = this.monitors.length;
        return wait_until(() => Main.layoutManager.monitors.length === count, `${count} monitors`);
    }

    /** Unplugs all monitors, and plugs in another one after a moment. */
    async swap_monitor(width: number, height: number) {
        for (const monitor of this.monitors.splice(0)) monitor.destroy();
        await this.wait_for_monitors();
        await Scripting.sleep(500);

        this.plug_in_monitor(width, height);
        await wait_until(() => Main.layoutManager.primaryMonitor?.width === width, 'the new monitor');
    }

    /** Turns the first monitor like a tablet, to a multiple of 90 degrees. The others stay beside it. */
    async rotate(degrees: Rotation) {
        record_event({ type: 'step', text: `Turn the screen to ${degrees}°` });
        await configure_monitors(monitors => {
            monitors[0]!.transform = degrees / 90;
            let x = 0;
            for (const monitor of monitors) {
                monitor.x = x;
                x += (monitor.transform % 2 === 0 ? monitor.width : monitor.height) / monitor.scale;
            }
        });
        const is_upright = () => {
            const { width, height } = global.display.get_monitor_geometry(0);
            return height > width;
        };
        await wait_until(() => is_upright() === (degrees % 180 === 90), `the screen to be at ${degrees}°`);
    }

    /** Closes everything and restores the settings and monitors, for the next test. */
    async reset() {
        Main.overview.hide();
        for (const app of this.other_apps.splice(0)) app.quit();
        for (const window of this.windows) window.meta.delete(global.get_current_time());
        await wait_until(() => this.windows.length === 0, 'all windows to be closed');

        for (const { settings, key, value } of this.old_settings.splice(0).toReversed()) {
            if (value) settings.set_value(key, value);
            else settings.reset(key);
        }
        if (!this.settings.get_tile_by_default()) await press('toggle-tiling');
        if (this.monitors.length > 1) await this.remove_monitors(...this.monitors.slice(1).map((_, i) => i + 1));
        await configure_monitors(([monitor]) =>
            Object.assign(monitor!, { x: 0, y: 0, scale: 1, transform: 0, primary: true }),
        );
        if (this.monitors.length > 0 && Main.layoutManager.primaryMonitor!.width !== 1280) {
            await this.swap_monitor(1280, 720);
        }

        global.workspace_manager.get_workspace_by_index(0)!.activate(global.get_current_time());
        await this.wait_until_idle();
        this.problems.length = 0;
    }
}
