// oxlint-disable no-await-in-loop

import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

import type { Desktop } from './desktop.js';
import type { Direction } from './input.js';

import { press, press_gnome } from './keyboard.js';
import { drag_in_overview } from './mouse.js';
import { GAP_INNER } from './rules.js';

/** One thing that a random test does. Windows are identified by the number they're opened with. */
export type Step = { pause: Pause } & (
    | { action: 'open' | 'close' | 'focus' | 'minimize'; window: number }
    | { action: 'send' | 'drag' | 'insert'; window: number; workspace: number }
    | { action: 'move' | 'to monitor'; direction: Direction }
    | { action: 'switch'; workspace: number }
    | { action: 'stack' | 'gaps' | 'lock' | 'plug in' | 'unplug' | 'swap' | 'rotate' }
);

/** Milliseconds until the next step, or until the windows stop changing. */
export type Pause = number | 'settle';

const PAUSES: Pause[] = [0, 20, 50, 100, 200, 400, 'settle'];
const WINDOWS = 5;
const WORKSPACES = 3;
const DIRECTIONS: Direction[] = ['left', 'right', 'up', 'down'];

/** How often each action appears, relative to the others. */
const FREQUENCIES: [Step['action'], number][] = [
    ['open', 4],
    ['stack', 4],
    ['focus', 2],
    ['switch', 2],
    ['drag', 2],
    ['insert', 2],
    ['move', 2],
    ['send', 1],
    ['close', 1],
    ['minimize', 1],
    ['gaps', 1],
    ['lock', 1],
    ['to monitor', 2],
    ['plug in', 2],
    ['unplug', 1],
    ['swap', 1],
    ['rotate', 1],
];
const ACTIONS = FREQUENCIES.flatMap(([action, frequency]) => Array.from({ length: frequency }, () => action));

/** Returns numbers from 0 up to 1 that only depend on the seed (mulberry32). */
export function random_numbers(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
}

/** Starts with a stack, as only stacks hide windows. */
export function random_steps(random: () => number, length: number): Step[] {
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const stack: Step[] = [
        { action: 'open', window: 1, pause: 'settle' },
        { action: 'stack', pause: 'settle' },
        { action: 'open', window: 2, pause: 'settle' },
    ];
    let opened = 2;

    const others = Array.from({ length }, (): Step => {
        const pause = pick(PAUSES);
        const action = pick(ACTIONS);
        const window = 1 + Math.floor(random() * opened);
        const workspace = Math.floor(random() * WORKSPACES);
        switch (action) {
            case 'open':
                if (opened === WINDOWS) return { action: 'focus', window, pause };
                opened += 1;
                return { action, window: opened, pause };
            case 'send':
            case 'drag':
            case 'insert':
                return { action, window, workspace, pause };
            case 'switch':
                return { action, workspace, pause };
            case 'move':
            case 'to monitor':
                return { action, direction: pick(DIRECTIONS), pause };
            case 'stack':
            case 'gaps':
            case 'lock':
            case 'plug in':
            case 'unplug':
            case 'swap':
            case 'rotate':
                return { action, pause };
            case 'focus':
            case 'close':
            case 'minimize':
                return { action, window, pause };
        }
    });
    return [...stack, ...others];
}

export function describe_step(step: Step): string {
    const target = 'window' in step ? ` window ${step.window}` : '';
    const wait = step.pause === 'settle' ? 'wait until nothing changes' : `wait ${step.pause} ms`;
    const text = {
        open: `open${target}`,
        close: `close${target}`,
        focus: `focus${target}`,
        minimize: `minimize${target}`,
        send: `send${target} to workspace ${'workspace' in step ? step.workspace : ''}`,
        switch: `switch to workspace ${'workspace' in step ? step.workspace : ''}`,
        stack: 'toggle stacking (Super+S)',
        gaps: 'change the gaps',
        move: `move the focused window ${'direction' in step ? step.direction : ''} (adjustment mode)`,
        lock: 'lock and unlock the session',
        'to monitor': `move the focused window to the monitor ${'direction' in step ? step.direction : ''}`,
        'plug in': 'plug in a second monitor',
        unplug: 'unplug the second monitor',
        swap: 'swap the only monitor for a larger one, or back',
        rotate: 'turn the first monitor by 90 degrees, or back',
        drag: `drag${target} onto workspace ${'workspace' in step ? step.workspace : ''} in the overview`,
        insert: `drag${target} in front of workspace ${'workspace' in step ? step.workspace : ''} in the overview`,
    }[step.action];
    return `${text}, ${wait}`;
}

/** Performs a step without waiting for its effect. Returns false if it makes no sense at this point. */
async function perform(desktop: Desktop, step: Step): Promise<boolean> {
    const time = global.get_current_time();
    const window = 'window' in step ? desktop.windows.find(({ name }) => name === `window ${step.window}`) : undefined;

    switch (step.action) {
        case 'open':
            await desktop.create_window(`window ${step.window}`);
            return true;
        case 'close':
            window?.meta.delete(time);
            return !!window;
        case 'focus':
            if (!window || window.focused) return false;
            // Like clicking a notification, this can also switch the workspace
            window.meta.get_workspace().activate_with_focus(window.meta, time);
            return true;
        case 'minimize':
            if (!window || window.meta.minimized) return false;
            window.meta.minimize();
            return true;
        case 'send':
            if (!window || window.workspace === step.workspace) return false;
            if (step.workspace >= global.workspace_manager.n_workspaces) return false;
            window.meta.change_workspace_by_index(step.workspace, false);
            return true;
        case 'drag':
        case 'insert': {
            if (!window || window.meta.minimized) return false;
            if (step.action === 'drag' && window.workspace === step.workspace) return false;
            const target =
                step.action === 'drag' ? { onto_workspace: step.workspace } : { before_workspace: step.workspace };
            return drag_in_overview(window, target, step.pause === 'settle' ? 0 : step.pause);
        }
        case 'move':
            if (!global.display.focus_window) return false;
            await press('tile-enter');
            await press(`tile-move-${step.direction}`);
            await Scripting.sleep(100);
            await press('tile-accept');
            return true;
        case 'to monitor': {
            const direction = {
                left: Meta.DisplayDirection.LEFT,
                right: Meta.DisplayDirection.RIGHT,
                up: Meta.DisplayDirection.UP,
                down: Meta.DisplayDirection.DOWN,
            }[step.direction];
            const focused = global.display.focus_window;
            if (!focused || global.display.get_monitor_neighbor_index(focused.get_monitor(), direction) < 0)
                return false;
            await press_gnome(`move-to-monitor-${step.direction}`);
            return true;
        }
        case 'plug in':
            if (Main.layoutManager.monitors.length > 1) return false;
            await desktop.add_monitor(1920, 1080);
            return true;
        case 'unplug':
            if (Main.layoutManager.monitors.length === 1) return false;
            await desktop.remove_monitors();
            return true;
        case 'swap': {
            const { monitors, primaryMonitor } = Main.layoutManager;
            if (monitors.length > 1) return false;
            if (primaryMonitor!.width === 1280) await desktop.swap_monitor(1920, 1080);
            else await desktop.swap_monitor(1280, 720);
            return true;
        }
        case 'rotate': {
            const { width, height } = global.display.get_monitor_geometry(0);
            await desktop.rotate(width > height ? 90 : 0);
            return true;
        }
        case 'lock':
            await desktop.lock();
            await desktop.unlock();
            return true;
        case 'switch': {
            const workspace = global.workspace_manager.get_workspace_by_index(step.workspace);
            if (!workspace || workspace.active) return false;
            workspace.activate(time);
            return true;
        }
        case 'stack':
            if (!global.display.focus_window) return false;
            await press('toggle-stacking-global');
            return true;
        case 'gaps': {
            desktop.configure({ 'gap-inner': desktop.settings.get_gap_inner() === GAP_INNER ? 2 : GAP_INNER });
            return true;
        }
    }
}

export interface Outcome {
    problems: string[];
    /** The steps up to the first problem, without those that made no sense. */
    performed: Step[];
}

/** Starts from an empty desktop, performs the steps, and looks for problems on every workspace. */
export async function perform_all(desktop: Desktop, steps: Step[]): Promise<Outcome> {
    await desktop.reset();
    const performed: Step[] = [];
    const outcome = () => ({ problems: [...desktop.problems], performed });

    const settle = async () => {
        await desktop.settle();
        desktop.expect_everything_tiled();
    };

    for (const step of steps) {
        if (!(await perform(desktop, step))) continue;
        performed.push(step);
        if (step.pause === 'settle') await settle();
        else if (step.pause > 0) await Scripting.sleep(step.pause);
        if (desktop.problems.length > 0) return outcome();
    }

    await settle();
    const { workspace_manager } = global;
    for (let i = 0; i < workspace_manager.n_workspaces && desktop.problems.length === 0; i += 1) {
        const workspace = workspace_manager.get_workspace_by_index(i)!;
        if (workspace.active) continue;
        workspace.activate(global.get_current_time());
        await settle();
    }
    return outcome();
}
