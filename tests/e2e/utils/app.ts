import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import type { Color } from './drawing.js';

export const TEST_APP = `${GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])}/test_app.js`;

/** What the app reads from its standard input, one per line. It answers with the ID once it's done. */
export type Command = { id: number } & (
    | { action: 'open'; title: string; color: Color; min_width: number; min_height: number }
    | { action: 'sync' }
);

/** Controls a process of `test_app.ts`, which shows the tests' windows. */
export class App {
    private readonly process: Gio.Subprocess;
    private readonly answers: Gio.DataInputStream;
    private readonly waiting = new Map<number, () => void>();
    private last_id = 0;
    private has_quit = false;

    constructor(readonly application_id: string) {
        const { STDIN_PIPE, STDOUT_PIPE } = Gio.SubprocessFlags;
        this.process = Gio.Subprocess.new(['gjs', '-m', TEST_APP, application_id], STDIN_PIPE | STDOUT_PIPE);
        this.answers = new Gio.DataInputStream({ base_stream: this.process.get_stdout_pipe()! });
        this.read_answer();
    }

    /** Opens a window, and waits until the app has drawn it. */
    open(title: string, color: Color, { min_width = 0, min_height = 0 } = {}): Promise<void> {
        return this.send({ action: 'open', title, color, min_width, min_height, id: this.next_id() });
    }

    /** Waits until the app has handled everything that GNOME has told it. */
    sync(): Promise<void> {
        return this.send({ action: 'sync', id: this.next_id() });
    }

    quit() {
        this.has_quit = true;
        this.process.force_exit();
    }

    private next_id(): number {
        this.last_id += 1;
        return this.last_id;
    }

    private send(command: Command): Promise<void> {
        if (this.has_quit) return Promise.resolve();
        return new Promise(resolve => {
            this.waiting.set(command.id, resolve);
            this.process.get_stdin_pipe()!.write_all(`${JSON.stringify(command)}\n`, null);
        });
    }

    private read_answer() {
        this.answers.read_line_async(GLib.PRIORITY_DEFAULT, null, (_, result) => {
            const [line] = this.answers.read_line_finish_utf8(result);
            if (line === null) {
                // Nobody has to wait for an app that has quit
                this.has_quit = true;
                for (const resolve of this.waiting.values()) resolve();
                return;
            }
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            const { id } = JSON.parse(line) as { id: number };
            this.waiting.get(id)?.();
            this.waiting.delete(id);
            this.read_answer();
        });
    }
}
