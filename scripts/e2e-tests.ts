// oxlint-disable no-await-in-loop

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
    closeSync,
    existsSync,
    globSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Result } from '../tests/e2e/utils/session.js';

import { type Recording, save_comparison, save_video } from './video.js';

const [zip, ...selected] = process.argv.slice(2);
if (!zip) throw new Error('Usage: e2e-tests.ts path/to/shatter-shell.zip [test.js]...');

/** An older build to compare with, which records all tests with both. */
const before = process.env['BEFORE'];
if (before) Object.assign(process.env, { RECORD: '1', KNOWN_BUGS: '1' });

const files = selected.length > 0 ? selected : globSync('tests/e2e/target/*.test.js').sort();
const concurrency = Number(process.env['JOBS'] ?? 1);
/** How long one test may take. */
const timeout = 120_000;
const fuzz_timeout = 1_800_000;
const first_seed = Number(process.env['SEED'] ?? Math.floor(Math.random() * 1e6));
const EXTENSION_PATH = 'extensions/shatter-shell@';
const results_dir = 'tests/e2e/results';

/** The errors that GNOME Shell logged with the extension in their stack trace, without repeating any. */
function extension_errors(log: string): string[] {
    const errors: string[] = [];
    const lines = log.split('\n');
    for (const [i, line] of lines.entries()) {
        const [, message] = line.split('JS ERROR: ');
        if (message === undefined) continue;

        const trace_end = lines.findIndex((other, j) => j > i && !/@.*:\d+:\d+$/.test(other));
        const error = [message, ...lines.slice(i + 1, trace_end)].join('\n');
        if (error.includes(EXTENSION_PATH) && !errors.includes(error)) errors.push(error);
    }
    return errors;
}

function remove_runtime_dir(dir: string) {
    // Daemons that are still shutting down can write to it again
    for (let attempt = 0; attempt < 10; attempt += 1) {
        for (const mount of ['doc', 'gvfs']) spawnSync('fusermount3', ['-uz', join(dir, mount)]);
        try {
            rmSync(dir, { recursive: true, force: true });
            return;
        } catch {
            spawnSync('sleep', ['0.2']);
        }
    }
    console.warn(`Couldn't remove ${dir}`);
}

interface Session {
    /** Is empty if the shell stopped before the first test. */
    results: Result[];
    log: string;
    /** Is null if the shell was killed because it took too long. */
    code: number | null;
}

function describe_exit(code: number | null): string {
    return code === null ? 'GNOME Shell took too long' : `GNOME Shell exited with ${code}`;
}

interface Build {
    zip: string;
    /** Where to keep the recordings for a comparison, instead of saving a video of each failing test. */
    frames_dir?: string;
}

/** Runs the tests of a file, and saves the recordings of those that fail. */
async function run_in_shell(build: Build, file: string, name: string, env: Record<string, string>): Promise<Session> {
    const started = Date.now();
    const runtime_dir = mkdtempSync(join(tmpdir(), 'shatter-shell-'));
    const frames_dir = build.frames_dir ?? join(runtime_dir, 'frames');
    mkdirSync(frames_dir, { recursive: true });

    const result_file = join(runtime_dir, 'result.json');
    const log_file = join(runtime_dir, 'log.txt');
    const log_fd = openSync(log_file, 'w');

    let stop = () => {};
    const stop_shell = () => stop();
    const clean_up = () => remove_runtime_dir(runtime_dir);
    // Cleaning up takes a while, so all shells are stopped before that, in case the runner is killed during it
    process.prependOnceListener('exit', stop_shell);
    process.once('exit', clean_up);

    try {
        execFileSync('glib-compile-schemas', ['--strict', `--targetdir=${runtime_dir}`, 'schemas']);

        const args = ['--', 'gnome-shell-test-tool', '--headless', '--extension', build.zip];
        // Starts without a monitor, so that the test can plug in its own
        if (file.includes('.hotplug.')) args.push('--hotplug');
        args.push('tests/e2e/target/utils/session.js');

        const shell = spawn('dbus-run-session', args, {
            // A process group of its own, so that stopping a test also stops the shell and its windows
            detached: true,
            stdio: ['ignore', log_fd, log_fd],
            env: {
                ...process.env,
                TEST_FILE: resolve(file),
                FRAMES_DIR: frames_dir,
                RESULT_FILE: result_file,
                ...env,
                // The session also starts services that aren't part of the test, such as the calendar's
                HOME: runtime_dir,
                XDG_CACHE_HOME: join(runtime_dir, '.cache'),
                XDG_CONFIG_HOME: join(runtime_dir, '.config'),
                XDG_DATA_HOME: join(runtime_dir, '.local/share'),
                XDG_STATE_HOME: join(runtime_dir, '.local/state'),
                XDG_RUNTIME_DIR: runtime_dir,
                GSETTINGS_SCHEMA_DIR: runtime_dir,
                GNOME_SHELL_SESSION_MODE: 'user',
                // Selects GNOME's defaults, such as dynamic workspaces
                XDG_CURRENT_DESKTOP: 'GNOME',
                META_DBUS_RUNNER_DISABLE_LOGIND_PASSTHROUGH: '1',
                // The pictures of the test tool's own wallpaper don't exist, which makes GNOME crash some time later
                SHELL_BACKGROUND_IMAGE: resolve('icons/shatter-shell-auto-off-symbolic.svg'),
                GDK_DEBUG: 'no-portals',
                GTK_A11Y: 'none',
                GSK_RENDERER: 'cairo',
                LIBGL_ALWAYS_SOFTWARE: '1',
                MESA_SHADER_CACHE_DISABLE: '1',
            },
        });
        closeSync(log_fd);

        stop = () => {
            if (shell.pid && shell.exitCode === null && shell.signalCode === null) process.kill(-shell.pid, 'SIGKILL');
        };
        // Results are saved whenever a test starts or ends
        const watchdog = setInterval(() => {
            const last_change = existsSync(result_file) ? statSync(result_file).mtimeMs : started;
            if (Date.now() - last_change > (file.endsWith('.fuzz.js') ? fuzz_timeout : timeout)) stop();
        }, 1000);

        const code = await new Promise<number | null>((resolve, reject) => {
            shell.on('error', reject);
            shell.on('exit', resolve);
        }).finally(() => clearInterval(watchdog));

        const log = readFileSync(log_file, 'utf8');
        // A service of the session can still write to the test tool's folder while the tool deletes it, which fails
        const only_clean_up_failed = /^OSError: .* Directory not empty: /m.test(log);
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const results = existsSync(result_file) ? (JSON.parse(readFileSync(result_file, 'utf8')) as Result[]) : [];
        for (const [i, result] of results.entries()) {
            if (result.status === 'running') Object.assign(result, { status: 'failed', message: describe_exit(code) });
            if (build.frames_dir) continue;
            const problems = [...result.failed_attempts];
            if (result.status === 'failed' && !result.passed_again) problems.push(result.message);
            for (const [attempt, problem] of problems.entries()) {
                const attempt_name = problems.length > 1 ? `attempt-${attempt + 1}` : '';
                const parts = [name, result.name.replace(/\W+/g, '-'), attempt_name];
                const video = join(results_dir, `${parts.filter(Boolean).join('.')}.mp4`);
                const recording = { frames_dir: join(frames_dir, `${i}-${attempt}`), problem };
                await save_video(recording, video, { file: basename(name, '.test'), test: result.name });
            }
        }
        return { results, log, code: only_clean_up_failed ? 0 : code };
    } finally {
        process.off('exit', stop_shell);
        process.off('exit', clean_up);
        clean_up();
    }
}

// Being stopped doesn't run the exit handlers, which would leave shells running
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(1));

/** Runs all tests of a file. If the shell crashes or hangs, the tests after that run in a new one. */
async function run_tests(build: Build, file: string, name: string, env: Record<string, string>): Promise<Result[]> {
    const results: Result[] = [];
    const logs: string[] = [];

    for (let first = 0; first !== -1;) {
        const { results: found, log, code } = await run_in_shell(build, file, name, { ...env, FIRST_CASE: `${first}` });
        logs.push(log);

        const next = found.findIndex(({ status }, i) => i >= first && status === 'waiting');
        const finished = found.slice(first, next === -1 ? undefined : next);
        first = next;
        results.push(...finished);
        const stopped_early = code !== 0 || next !== -1 || found.length === 0;
        if (stopped_early && finished.every(({ status }) => status !== 'failed')) {
            const last = finished.findLast(({ status }) => status === 'passed');
            const when = last ? `after "${last.name || name}"` : `before the next test:\n${log.slice(-3000)}`;
            results.push({
                name: 'the shell keeps running',
                status: 'failed',
                message: `${describe_exit(code)} ${when}`,
                failed_attempts: [],
                passed_again: false,
            });
            // A shell that can't even start won't do so the next time either
            if (!last) break;
        }
    }

    const log = logs.join('\n');
    const errors = extension_errors(log);
    if (errors.length > 0) {
        const message = errors.join('\n');
        results.push({
            name: 'the extension logs no errors',
            status: 'failed',
            message,
            failed_attempts: [],
            passed_again: false,
        });
    }
    if (results.some(({ status }) => status === 'failed')) {
        mkdirSync(results_dir, { recursive: true });
        const saved = join(results_dir, `${name}.log`);
        writeFileSync(saved, log);
        console.log(`Saved the log to ${saved}`);
    }
    return results;
}

/** Runs the tests of a file with both builds, and shows them side by side. Returns the results of the newer build. */
async function compare(old_zip: string, file: string, name: string, env: Record<string, string>): Promise<Result[]> {
    const dir = mkdtempSync(join(tmpdir(), 'shatter-shell-'));
    try {
        const builds = [old_zip, zip!].map((path, i) => ({ zip: path, frames_dir: join(dir, `${i}`) }));
        const [old_results, results] = await Promise.all(
            builds.map((build, i) => run_tests(build, file, i === 0 ? `${name}.before` : name, env)),
        );
        for (const [i, result] of results.entries()) {
            const old_result = old_results.find(other => other.name === result.name);
            if (!old_result) continue;
            const [old_recording, recording] = [old_result, result].map(
                ({ message, failed_attempts }, side): Recording => {
                    return {
                        frames_dir: join(builds[side].frames_dir, `${i}-${failed_attempts.length}`),
                        problem: message,
                    };
                },
            );
            const parts = [name, result.name.replace(/\W+/g, '-'), 'comparison'];
            const video = join(results_dir, `${parts.filter(Boolean).join('.')}.mp4`);
            await save_comparison(old_recording, recording, video, {
                file: basename(name, '.test'),
                test: result.name,
            });
        }
        return results;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function check(context: TestContext, { status, message, failed_attempts, passed_again }: Result) {
    if (passed_again) context.diagnostic('passed when it ran again to be recorded, so there may be a race');
    for (const problem of failed_attempts) context.diagnostic(`flaky, ran again after: ${problem}`);
    if (status === 'skipped') context.skip(message);
    else if (status !== 'passed') throw new Error(message);
}

/** Reports the tests of a file, which are only known once they have run. */
async function run_file(context: TestContext, file: string, variant = '', env: Record<string, string> = {}) {
    const name = [basename(file, '.js'), variant].filter(Boolean).join('.');
    const results = before ? await compare(before, file, name, env) : await run_tests({ zip: zip! }, file, name, env);
    for (const result of results) {
        if (!result.name) check(context, result);
        else await context.test(result.name, subtest => check(subtest, result));
    }
}

test('e2e tests', { concurrency }, async t => {
    const runs = files.flatMap(file => {
        const name = basename(file);
        if (name.endsWith('.fuzz.js')) {
            // Each shell looks for something else
            return Array.from({ length: concurrency }, (_, i) => {
                const SEED = `${first_seed + i}`;
                return t.test(`${name} [seed ${SEED}]`, context => run_file(context, file, `seed-${SEED}`, { SEED }));
            });
        }
        if (name.endsWith('.inputs.test.js')) {
            return ['keyboard', 'mouse', 'touch'].map(INPUT =>
                t.test(`${name} [${INPUT}]`, context => run_file(context, file, INPUT, { INPUT })),
            );
        }
        return [t.test(name, context => run_file(context, file))];
    });
    await Promise.all(runs);
});
