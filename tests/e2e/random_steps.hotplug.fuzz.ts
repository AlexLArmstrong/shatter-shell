// oxlint-disable no-await-in-loop

import GLib from 'gi://GLib';

import type { Desktop } from './utils/desktop.js';
import type { Options } from './utils/session.js';

import { start_recording } from './utils/recorder.js';
import { describe_step, type Outcome, perform_all, random_numbers, random_steps, type Step } from './utils/steps.js';

export const options: Options = { monitors: [{ width: 1280, height: 720 }], record: false };

const LENGTH = 12;
/** A problem that depends on a race doesn't appear every time. */
const ATTEMPTS = 3;

const seed = Number(GLib.getenv('SEED'));
const seconds = Number(GLib.getenv('DURATION') ?? 300);
const replay = GLib.getenv('REPLAY');

/** Repeats the steps until a problem appears. */
async function find_problem(desktop: Desktop, steps: Step[], attempts = ATTEMPTS): Promise<Outcome | null> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        const outcome = await perform_all(desktop, steps);
        if (outcome.problems.length > 0) return outcome;
    }
    return null;
}

/**
 * Makes the steps as few and as simple as possible while there's still a problem.
 *
 * In the end, no single step and no two steps can be left out.
 */
async function shrink(desktop: Desktop, found: Step[], attempts: number): Promise<Step[]> {
    let shortest = found;
    const still_a_problem = async (steps: Step[]) => {
        const outcome = await find_problem(desktop, steps, attempts);
        if (!outcome) return false;
        shortest = outcome.performed;
        console.log(`shatter-shell: Still a problem with ${JSON.stringify(shortest)}`);
        return true;
    };

    for (let length = Infinity; shortest.length < length;) {
        length = shortest.length;
        for (let count = Math.floor(length / 2); count > 0; count = Math.floor(count / 2)) {
            for (let i = shortest.length - count; i >= 0; i -= 1) {
                if (await still_a_problem(shortest.toSpliced(i, count))) i = Math.min(i, shortest.length - count + 1);
            }
        }
        for (let i = shortest.length - 1; i > 1; i -= 1) {
            for (let j = i - 2; j >= 0; j -= 1) {
                if (await still_a_problem(shortest.toSpliced(i, 1).toSpliced(j, 1))) {
                    i = shortest.length;
                    break;
                }
            }
        }
    }

    // The pauses that are left are the ones that matter
    for (let i = 0; i < shortest.length; i += 1) {
        const step = shortest[i]!;
        if (step.pause !== 'settle') await still_a_problem(shortest.with(i, { ...step, pause: 'settle' }));
    }
    return shortest;
}

async function report(desktop: Desktop, steps: Step[]) {
    const stop_recording = start_recording('0-0');
    let last: string[] = [];
    let count = 0;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const { problems } = await perform_all(desktop, steps);
        if (problems.length === 0) continue;
        last = problems;
        count += 1;
    }
    await stop_recording();
    await desktop.reset();

    if (count === 0 && replay) return;
    desktop.report(
        [
            `A problem appeared in ${count} of ${ATTEMPTS} attempts after ${steps.length} steps:`,
            ...steps.map((step, i) => `  ${i + 1}. ${describe_step(step)}`),
            ...last,
            `To repeat them: make fuzz REPLAY='${JSON.stringify(steps)}'`,
        ].join('\n'),
    );
}

/** Performs random steps until a problem appears, and then finds the fewest steps that lead to one. */
export async function run(desktop: Desktop) {
    if (replay) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        await report(desktop, JSON.parse(replay) as Step[]);
        return;
    }

    const random = random_numbers(seed);
    const end = GLib.get_monotonic_time() + seconds * 1e6;
    for (let round = 1; GLib.get_monotonic_time() < end; round += 1) {
        const { problems, performed } = await perform_all(desktop, random_steps(random, LENGTH));
        console.log(`shatter-shell: Round ${round}: ${performed.map(({ action }) => action).join(', ')}`);
        if (problems.length === 0) continue;

        console.log(
            `shatter-shell: Round ${round} found a problem after ${performed.length} steps: ${problems.join('; ')}`,
        );
        // A problem that never comes back can't be shortened, but it's still a bug
        const repeatable = await find_problem(desktop, performed);
        let steps = performed;
        if (repeatable) {
            // Trying everything once is faster, but keeps steps that a race needs only sometimes
            steps = await shrink(desktop, repeatable.performed, 1);
            steps = await shrink(desktop, steps, ATTEMPTS);
        }
        await report(desktop, steps);
        return;
    }
}
