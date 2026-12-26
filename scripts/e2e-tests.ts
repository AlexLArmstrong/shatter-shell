import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, globSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';

const [zip, ...selected] = process.argv.slice(2);
if (!zip) throw new Error('Usage: e2e-tests.ts path/to/shatter-shell.zip [test.js]...');

const files = selected.length > 0 ? selected : globSync('tests/e2e/target/*.test.js').sort();
const concurrency = Number(process.env['JOBS'] ?? 1);
/** How long one test may take. */
const timeout = 120_000;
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

async function run_in_shell(file: string, signal: AbortSignal) {
    const runtime_dir = mkdtempSync(join(tmpdir(), 'shatter-shell-'));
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

        const args = ['--', 'gnome-shell-test-tool', '--headless', '--extension', zip!, file];

        const shell = spawn('dbus-run-session', args, {
            // A process group of its own, so that stopping a test also stops the shell and its windows
            detached: true,
            stdio: ['ignore', log_fd, log_fd],
            env: {
                ...process.env,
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
        signal.addEventListener('abort', stop);

        const code = await new Promise<number | null>((resolve, reject) => {
            shell.on('error', reject);
            shell.on('exit', resolve);
        });
        const log = readFileSync(log_file, 'utf8');
        // A service of the session can still write to the test tool's folder while the tool deletes it, which fails
        const only_clean_up_failed = /^OSError: .* Directory not empty: /m.test(log);
        const errors = extension_errors(log);
        if ((code === 0 || only_clean_up_failed) && errors.length === 0) return;

        mkdirSync(results_dir, { recursive: true });
        const saved = join(results_dir, `${basename(file, '.js')}.log`);
        writeFileSync(saved, log);
        console.log(`Saved the log to ${saved}`);
        if (code !== 0) throw new Error(`GNOME Shell exited with ${code}\n${log.slice(-3000)}`);
        throw new Error(`The extension logged errors:\n${errors.join('\n')}`);
    } finally {
        process.off('exit', stop_shell);
        process.off('exit', clean_up);
        clean_up();
    }
}

// Being stopped doesn't run the exit handlers, which would leave shells running
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(1));

test('e2e tests', { concurrency }, async t => {
    await Promise.all(
        files.map(file => t.test(basename(file), { timeout }, ({ signal }) => run_in_shell(file, signal))),
    );
});
