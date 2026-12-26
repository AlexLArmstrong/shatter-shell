// oxlint-disable no-await-in-loop

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { InputName } from './input.js';
import type { Run, TaggedCase } from './tags.js';

import { Desktop, type MonitorSize } from './desktop.js';
import { wake_pointer } from './mouse.js';
import { watch_sources } from './pending.js';
import { start_recording } from './recorder.js';
import { GAP_INNER, GAP_OUTER } from './rules.js';
import { AnimateWindows, ExtensionSettings } from './settings.js';
import { wait_until } from './wait.js';

export interface Options {
    /** The monitors to start with, from left to right. Only for tests whose names end in `.hotplug.test.ts`. */
    monitors?: MonitorSize[];
    /**
     * Skips the only test of a file until this issue is fixed. For one of several cases, see `tags.ts`.
     *
     * A bug can also belong to one input, as in `{ touch: '#1' }`.
     */
    known_bug?: string | Partial<Record<InputName, string>>;
    /** Runs the only test of a file up to three times, because of this. */
    flaky?: string;
    /** Keeps the settings of a new user, instead of tiling windows without gaps and animations. */
    fresh_install?: boolean;
    /** Whether to record the test if it fails, which is the default. */
    record?: boolean;
}

/** Tests that share a shell. The desktop is reset between them. */
export type Cases = Record<string, Run | TaggedCase>;

/** Has either one test, or several with names. */
interface TestModule {
    options?: Options;
    run?: Run;
    cases?: Cases;
}

/** What the runner reads once the shell has exited. */
export interface Result {
    /** Is empty for the only test in a file. */
    name: string;
    status: 'waiting' | 'running' | 'passed' | 'failed' | 'skipped';
    message: string;
    /** Why each attempt before this one failed, if the test is flaky. */
    failed_attempts: string[];
    /** Whether it failed, but not again when it was recorded. */
    passed_again: boolean;
}

/** How often a flaky test may run. */
const MAX_ATTEMPTS = 3;

const test_file = GLib.getenv('TEST_FILE')!;
/** Only runs the cases whose name contains this. */
const selected_case = GLib.getenv('CASE') ?? '';
/** Continues with this case, because the shell of the ones before it has stopped. */
const first_case = Number(GLib.getenv('FIRST_CASE') ?? 0);
const run_known_bugs = GLib.getenv('KNOWN_BUGS') === '1';
const record_all = GLib.getenv('RECORD') === '1';
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const test = (await import(`file://${test_file}`)) as TestModule;
const { monitors = [], fresh_install = false, record = true } = test.options ?? {};

const desktop = new Desktop(GLib.getenv('INPUT'));

function set_up_tiling() {
    const settings = new ExtensionSettings();
    settings.set_need_overrides_setup(false);
    settings.set_tile_by_default(true);
    settings.set_gap_inner(GAP_INNER);
    settings.set_gap_outer(GAP_OUTER);
    settings.set_smart_gaps(false);
    settings.set_active_hint(true);
    settings.set_animate_windows(AnimateWindows.OFF);

    // What the welcome dialog does for users, as GNOME uses some of the extension's shortcuts itself
    const shortcuts: [schema_id: string, name: string, value: string[]][] = [
        ['org.gnome.desktop.wm.keybindings', 'maximize', []],
        ['org.gnome.desktop.wm.keybindings', 'unmaximize', ['<Alt>F5']],
        ['org.gnome.desktop.wm.keybindings', 'toggle-maximized', ['<Super>m', '<Alt>F10']],
        ['org.gnome.desktop.wm.keybindings', 'close', ['<Super>q', '<Alt>F4']],
        ['org.gnome.mutter.keybindings', 'toggle-tiled-left', []],
        ['org.gnome.mutter.keybindings', 'toggle-tiled-right', []],
        ['org.gnome.mutter.wayland.keybindings', 'restore-shortcuts', []],
        ['org.gnome.settings-daemon.plugins.media-keys', 'screensaver', ['<Super>Escape', '<Super>l']],
        ['org.gnome.settings-daemon.plugins.media-keys', 'rotate-video-lock-static', ['XF86RotationLockToggle']],
        ['org.gnome.shell.keybindings', 'toggle-message-tray', ['<Super>v']],
        ['org.gnome.shell.keybindings', 'toggle-quick-settings', []],
    ];
    for (const [schema_id, name, value] of shortcuts) new Gio.Settings({ schema_id }).set_strv(name, value);
}

/** GNOME calls this before the extension reads its settings. */
export function init() {
    watch_sources();
    for (const { width, height } of monitors) desktop.plug_in_monitor(width, height);
    if (!fresh_install) set_up_tiling();
    // Otherwise GNOME ignores the settings for the background
    GLib.unsetenv('SHELL_BACKGROUND_IMAGE');
    // Dark colors, which can't be mistaken for one of the test windows
    const background = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
    background.set_string('picture-options', 'none');
    background.set_string('color-shading-type', 'vertical');
    background.set_string('primary-color', '#1e1e2e');
    background.set_string('secondary-color', '#313244');
    new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' }).set_string('color-scheme', 'prefer-dark');
    // The pointer starts in the corner, so moving it would open the overview
    new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' }).set_boolean('enable-hot-corners', false);
}

async function start() {
    // Otherwise GNOME fails at the end, as its helper quits when it isn't used for 30 seconds
    await Scripting.disableHelperAutoExit();

    // Hiding the overview has no effect while GNOME still animates its start
    await wait_until(() => {
        if (Main.overview.visible && !Main.overview.animationInProgress) Main.overview.hide();
        return !Main.overview.visible && !Main.layoutManager._startingUp;
    }, 'the overview to close');
    await wait_until(() => !!Main.panel.statusArea['shatter-shell'], 'the extension to be enabled');
    await wake_pointer();
    await Scripting.waitLeisure();
    if (Main.overview.visible) throw new Error('The overview opened again');
}

async function run_test(run: Run): Promise<Pick<Result, 'status' | 'message'>> {
    try {
        await run(desktop);
        if (desktop.windows.length > 0) await desktop.settle();
    } catch (error) {
        const stack = error instanceof Error ? `\n${error.stack}` : '';
        desktop.problems.push(`${error}${stack}`);
    }
    const message = desktop.problems.join('\n');
    return { status: message ? 'failed' : 'passed', message };
}

function find_tests(): (TaggedCase & { name: string })[] {
    if (test.run) {
        const { known_bug: bug, flaky } = test.options ?? {};
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const known_bug = typeof bug === 'object' ? bug[GLib.getenv('INPUT') as InputName] : bug;
        return [{ name: '', run: test.run, known_bug, flaky }];
    }
    return Object.entries(test.cases ?? {})
        .filter(([name]) => name.includes(selected_case))
        .map(([name, test_case]) => {
            const { run, known_bug, flaky } = typeof test_case === 'function' ? { run: test_case } : test_case;
            return { name, run, known_bug, flaky };
        });
}

export async function run() {
    const tests = find_tests();
    const results = tests.map(({ name, known_bug }): Result => {
        const result: Result = { name, status: 'waiting', message: '', failed_attempts: [], passed_again: false };
        if (!known_bug || run_known_bugs) return result;
        return Object.assign(result, { status: 'skipped', message: `known bug: ${known_bug}` });
    });
    // The runner needs this if the shell crashes or hangs too
    const save = () => GLib.file_set_contents(GLib.getenv('RESULT_FILE')!, JSON.stringify(results));

    const attempt = async (i: number, recorded: boolean) => {
        const result = results[i]!;
        result.status = 'running';
        save();
        const stop_recording = recorded ? start_recording(`${i}-${result.failed_attempts.length}`) : null;
        const { status, message } = await run_test(tests[i]!.run);
        await stop_recording?.();
        return { status, message };
    };

    if (results.some(({ status }) => status !== 'skipped')) await start();
    save();
    for (const [i, { name, known_bug, flaky }] of tests.entries()) {
        const result = results[i]!;
        const { failed_attempts } = result;
        if (i < first_case || result.status === 'skipped') continue;

        // Recording takes time, so only tests that are expected to fail are recorded right away
        const recorded = record && (record_all || !!known_bug || !!flaky);
        const max_attempts = flaky ? MAX_ATTEMPTS : 1;
        Object.assign(result, await attempt(i, recorded));
        while (result.status === 'failed' && failed_attempts.length + 1 < max_attempts) {
            failed_attempts.push(result.message);
            // oxlint-disable-next-line no-await-in-loop
            await desktop.reset();
            Object.assign(result, await attempt(i, recorded));
        }
        if (result.status === 'failed' && record && !recorded) {
            const { message } = result;
            await desktop.reset();
            const again = await attempt(i, true);
            // It counts as failed even if it passes now
            result.status = 'failed';
            result.passed_again = again.status === 'passed';
            if (again.status === 'failed' && again.message !== message)
                result.message = `${message}\nWhen it ran again to be recorded: ${again.message}`;
        }
        save();
        if (name) await desktop.reset();
    }
}
