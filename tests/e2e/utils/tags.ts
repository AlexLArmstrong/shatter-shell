import type { Desktop } from './desktop.js';

export type Run = (desktop: Desktop) => Promise<void>;

export interface TaggedCase {
    /** The open issue, or what goes wrong. */
    known_bug?: string;
    /** Why the test sometimes fails although nothing is wrong. */
    flaky?: string;
    run: Run;
}

/** Skips a case until its bug is fixed. The fix then removes this tag, as in `known_bug('#95', async desktop => …)`. */
export function known_bug(bug: string, run: Run): TaggedCase {
    return { known_bug: bug, run };
}

/**
 * Runs a case again if it fails, up to three times in total.
 *
 * This is only for tests that can't be made reliable. If the extension is what sometimes fails, that's a `known_bug`.
 */
export function flaky(reason: string, run: Run): TaggedCase {
    return { flaky: reason, run };
}
