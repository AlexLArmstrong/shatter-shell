import type { Desktop } from './desktop.js';

export type Run = (desktop: Desktop) => Promise<void>;

export interface TaggedCase {
    /** The open issue, or what goes wrong. */
    known_bug?: string;
    run: Run;
}

/** Skips a case until its bug is fixed. The fix then removes this tag, as in `known_bug('#95', async desktop => …)`. */
export function known_bug(bug: string, run: Run): TaggedCase {
    return { known_bug: bug, run };
}
