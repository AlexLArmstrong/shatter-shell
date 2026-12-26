import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

interface Monitor {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** What a test did, at a time in microseconds. */
export type RecordedEvent = { time: number } & (
    | { type: 'screen'; width: number; height: number; monitors: Monitor[] }
    | { type: 'step'; text: string }
    | { type: 'keys'; keys: string[] }
    | { type: 'pointer'; x: number; y: number }
    | { type: 'button'; pressed: boolean }
    /** Has no position once the finger is lifted. */
    | { type: 'touch'; finger: number; x?: number; y?: number }
    | { type: 'end' }
);

/** Milliseconds between two frames, while something changes. */
const INTERVAL = 40;
/** How many frames may be compressed at the same time. */
const MAX_PENDING = 3;

type EventDetails = RecordedEvent extends infer Event ? (Event extends unknown ? Omit<Event, 'time'> : never) : never;

let events: RecordedEvent[] | null = null;

/** Remembers what the test does, to show it in the video. */
export function record_event(details: EventDetails) {
    events?.push({ time: GLib.get_monotonic_time(), ...details });
}

function save_frame(frames_dir: string): Promise<void> {
    // The runner reads how long to show each frame from these names
    const file = Gio.File.new_for_path(`${frames_dir}/${GLib.get_monotonic_time()}.png`);
    const { stage } = global;
    const rect = new Mtk.Rectangle({ x: 0, y: 0, width: stage.width, height: stage.height });
    // The video has a larger pointer of its own
    const content = stage.paint_to_content(rect, 1, null, Clutter.PaintFlag.NO_CURSORS);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const texture = (content as Clutter.TextureContent).get_texture();

    const stream = file.create(Gio.FileCreateFlags.NONE, null);
    return new Promise(resolve => {
        Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, 1, null, 0, 0, 1, stream, (_, result) => {
            try {
                Shell.Screenshot.composite_to_stream_finish(result);
            } catch {
                file.delete(null);
            }
            stream.close(null);
            resolve();
        });
    });
}

/** Saves frames and events for the runner's video until the returned function is called. */
export function start_recording(name: string): () => Promise<void> {
    const frames_dir = `${GLib.getenv('FRAMES_DIR')}/${name}`;
    GLib.mkdir_with_parents(frames_dir, 0o700);

    const { stage } = global;
    const recorded: RecordedEvent[] = [];
    events = recorded;
    const [x, y] = global.get_pointer();
    record_event({ type: 'pointer', x, y });

    let last_frame = 0;
    let is_outdated = false;
    let arrangement = '';
    const pending = new Set<Promise<void>>();
    const take_frame = () => {
        const now = GLib.get_monotonic_time();
        is_outdated = now - last_frame < INTERVAL * 1000 || pending.size >= MAX_PENDING;
        if (is_outdated || global.display.get_n_monitors() === 0) return;
        last_frame = now;

        const monitors = Array.from({ length: global.display.get_n_monitors() }, (_, i): Monitor => {
            const { x, y, width, height } = global.display.get_monitor_geometry(i);
            return { x, y, width, height };
        });
        if (arrangement !== JSON.stringify(monitors)) {
            record_event({ type: 'screen', width: stage.width, height: stage.height, monitors });
        }
        arrangement = JSON.stringify(monitors);
        // It may never finish if its monitor gets unplugged
        const frame = Promise.race([save_frame(frames_dir), Scripting.sleep(1000)]);
        pending.add(frame);
        void frame.then(() => pending.delete(frame));
    };

    // Between two paints, windows can have contents that aren't ready to be drawn
    const id = stage.connect('after-paint', take_frame);
    // The last change may have come too soon after another one
    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2 * INTERVAL, () => {
        if (is_outdated) stage.queue_redraw();
        return GLib.SOURCE_CONTINUE;
    });
    stage.queue_redraw();

    return async () => {
        // Shows the end, even if that was just a moment ago
        await Scripting.sleep(4 * INTERVAL);
        GLib.source_remove(timer);
        stage.disconnect(id);
        await Promise.all(pending);
        record_event({ type: 'end' });
        events = null;
        GLib.file_set_contents(`${frames_dir}/events.json`, JSON.stringify(recorded));
    };
}
