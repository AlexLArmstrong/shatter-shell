// oxlint-disable no-await-in-loop

import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

const INTERVAL = 50;

/** Waits for the condition to become true, and returns whether it did in time. */
export async function happens(condition: () => boolean, timeout: number): Promise<boolean> {
    for (let waited = 0; !condition(); waited += INTERVAL) {
        if (waited >= timeout) return false;
        await Scripting.sleep(INTERVAL);
    }
    return true;
}

export async function wait_until(condition: () => boolean, what: string, timeout = 10_000) {
    if (!(await happens(condition, timeout))) throw new Error(`Timed out waiting for ${what}`);
}
