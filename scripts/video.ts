import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { RecordedEvent } from '../tests/e2e/utils/recorder.js';

/** The frames and events that a test has saved. */
export interface Recording {
    frames_dir: string;
    /** Why the test failed, or empty if it passed. */
    problem: string;
}

export interface VideoText {
    /** The file that the test is in. */
    file: string;
    test: string;
}

interface Area {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** One recording at its place in the video. All times are in seconds from the start. */
interface Panel {
    label: string;
    area: Area;
    frames_dir: string;
    frames: { file: string; time: number }[];
    events: RecordedEvent[];
    length: number;
    problem: string;
}

/** Is below the screens, so that nothing covers them. */
const BAR_HEIGHT = 240;
const SINGLE: Area = { x: 0, y: 0, width: 1920, height: 1080 };
/** Has space for the labels above and for a gap in the middle. */
const SIDE_BY_SIDE = [
    { x: 0, y: 76, width: 1272, height: 716 },
    { x: 1288, y: 76, width: 1272, height: 716 },
] as const;
/** Is for several monitors, which are too wide to be side by side. */
const ONE_BELOW_THE_OTHER = [
    { x: 0, y: 76, width: 1920, height: 540 },
    { x: 0, y: 692, width: 1920, height: 540 },
] as const;
/** The width of a screen divided by its height, from which on it is wide. */
const WIDE = 2.4;
/** Seconds that the end is shown for, which has to be enough to read the problems. */
const END = 6;
/** Seconds that pressed keys stay visible. */
const KEYS_SHOWN = 1.2;
const BACKGROUND = '0x11111b';

/** Colors in the order that ASS subtitles want, which is blue, green and red. */
const [TEXT, MUTED, KEYCAP, TOUCH] = ['&HFFFFFF&', '&HDEC2BA&', '&H705B58&', '&HFAB489&'];
/** Browsers can play H.264, which is not what ffmpeg uses by default everywhere. Fedora only comes with OpenH264. */
const H264_ENCODERS = [
    ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'],
    ['-c:v', 'libopenh264', '-b:v', '3M'],
];
const [DARK_RED, DARK_GREEN] = ['&H2A1470&', '&H365A1E&'];
const POINTER = 'm 0 0 l 0 34 8 27 13 39 19 36 14 25 25 25';
const CIRCLE = 'm 0 -30 b 17 -30 30 -17 30 0 b 30 17 17 30 0 30 b -17 30 -30 17 -30 0 b -30 -17 -17 -30 0 -30';

function timestamp(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    return `${Math.floor(minutes / 60)}:${`${minutes % 60}`.padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
}

function escape(text: string): string {
    return text.replaceAll('\\', '/').replaceAll('{', '(').replaceAll('}', ')').replaceAll('\n', ' ');
}

/** Draws a box from its top left corner. */
function box(width: number, height: number, radius: number): string {
    const [right, bottom] = [width - radius, height - radius];
    // How far a curve's control points are from the corner to make it round
    const near = Math.round(radius * 0.45);
    return [
        `m ${radius} 0 l ${right} 0 b ${width - near} 0 ${width} ${near} ${width} ${radius}`,
        `l ${width} ${bottom} b ${width} ${height - near} ${width - near} ${height} ${right} ${height}`,
        `l ${radius} ${height} b ${near} ${height} 0 ${height - near} 0 ${bottom}`,
        `l 0 ${radius} b 0 ${near} ${near} 0 ${radius} 0`,
    ].join(' ');
}

function shorten(text: string, length: number): string {
    return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** Breaks a text into lines, and leaves out what doesn't fit. */
function wrap(text: string, length: number, max_lines: number): string[] {
    const lines = text.split('\n').flatMap(paragraph => {
        const wrapped = [''];
        for (const word of paragraph.trim().split(/\s+/)) {
            const longer = `${wrapped.at(-1)} ${word}`.trim();
            if (longer.length <= length) wrapped[wrapped.length - 1] = longer;
            else wrapped.push(word);
        }
        return wrapped.filter(Boolean).map(line => shorten(line, length));
    });
    if (lines.length <= max_lines) return lines;
    return [...lines.slice(0, max_lines - 1), `${shorten(lines[max_lines - 1], length - 2)} …`];
}

/** Draws what the tests did as subtitles, which players can't hide as ffmpeg makes them a part of the picture. */
function make_subtitles(panels: Panel[], text: VideoText, length: number): string {
    const lines: string[] = [];
    const show = (layer: number, from: number, to: number, content: string) => {
        if (to > from) lines.push(`Dialogue: ${layer},${timestamp(from)},${timestamp(to)},Text,,0,0,0,,${content}`);
    };
    const { width, height } = size_of(panels);
    const bar = height - BAR_HEIGHT;
    const end = length - END;

    show(
        1,
        0,
        length,
        `{\\pos(40,${bar + 24})\\fs44\\b1\\c${TEXT}}${escape(shorten(text.test || text.file.replaceAll('_', ' '), 90))}`,
    );
    if (text.test) show(1, 0, length, `{\\an9\\pos(${width - 40},${bar + 32})\\fs32\\c${MUTED}}${escape(text.file)}`);
    const part = width / panels.length;
    for (const [i, panel] of panels.entries()) {
        const { label, area, problem } = panel;
        if (label) show(1, 0, length, `{\\pos(${area.x + 40},${area.y - 60})\\fs44\\b1\\c${TEXT}}${label}`);
        show_pointers(panel, length, show);

        const left = part * i;
        const color = problem ? DARK_RED : DARK_GREEN;
        show(0, end, length, `{\\pos(${left},${bar})\\p1\\c${color}}${box(part, BAR_HEIGHT, 0)}`);
        const result = [label, problem.replace(/^Error: /, '') || 'Passed'].filter(Boolean).join(': ');
        for (const [line_index, line] of wrap(result, Math.floor(part / 19), 3).entries()) {
            const position = `${left + 40},${bar + 90 + line_index * 46}`;
            show(1, end, length, `{\\q2\\pos(${position})\\fs36\\c${TEXT}}${escape(line)}`);
        }
    }

    // Both sides of a comparison do the same, and the later one gets further
    const { events } = panels.at(-1)!;
    const next_time = (i: number, type: RecordedEvent['type']) =>
        Math.min(events.slice(i + 1).find(event => event.type === type)?.time ?? length, end);
    for (const [i, event] of events.entries()) {
        const from = event.time;
        if (event.type === 'step') {
            const step = escape(shorten(event.text, 80));
            show(1, from, next_time(i, 'step'), `{\\pos(40,${bar + 96})\\fs38\\c${MUTED}}${step}`);
        }
        if (event.type !== 'keys') continue;
        const to = Math.min(from + KEYS_SHOWN, next_time(i, 'keys'));
        const top = bar + 130;
        let right = width - 40;
        for (const key of event.keys.toReversed()) {
            const key_width = Math.max(72, 40 + key.length * 25);
            const position = `${right - key_width},${top}`;
            show(1, from, to, `{\\pos(${position})\\p1\\c${KEYCAP}}${box(key_width, 72, 14)}`);
            const middle = `${right - key_width / 2},${top + 36}`;
            show(2, from, to, `{\\an5\\pos(${middle})\\fs42\\b1\\c${TEXT}}${escape(key)}`);
            right -= key_width + 16;
        }
    }

    return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV
Style: Text,Adwaita Sans,32,&H00FFFFFF,&H00000000,&H00000000,0,1,0,0,7,40,40,0

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

/** Draws the mouse pointer and fingers on the screen. */
function show_pointers(
    { area, events }: Panel,
    length: number,
    show: (layer: number, from: number, to: number, content: string) => void,
) {
    let screen = { width: area.width, height: area.height };
    const place = (x: number, y: number) => {
        const scale = Math.min(area.width / screen.width, area.height / screen.height);
        const left = area.x + (area.width - screen.width * scale) / 2;
        const top = area.y + (area.height - screen.height * scale) / 2;
        return [Math.round(left + x * scale), Math.round(top + y * scale)].join(',');
    };
    /** Lets a shape move to where it's next, unless it rests there for a while first. */
    const travel = (from: string, to: string, duration: number) =>
        duration < 0.2 ? `\\move(${from},${to})` : `\\pos(${from})`;

    let pointer = place(0, 0);
    for (const [i, event] of events.entries()) {
        const from = event.time;
        if (event.type === 'screen') {
            screen = event;
        } else if (event.type === 'pointer') {
            pointer = place(event.x, event.y);
            // It would only distract from what the keyboard or a finger does
            const next = events.slice(i + 1).find(({ type }) => !['step', 'button', 'end'].includes(type));
            const to = next?.time ?? length;
            const target = next?.type === 'pointer' ? place(next.x, next.y) : pointer;
            const shape = `\\p1\\c&HFFFFFF&\\3c&H000000&\\bord2.5\\fscx130\\fscy130}${POINTER}`;
            show(5, from, to, `{${travel(pointer, target, to - from)}${shape}`);
        } else if (event.type === 'button' && event.pressed) {
            const release = events.slice(i + 1).find(other => other.type === 'button' && !other.pressed);
            const to = Math.max(from + 0.25, release?.time ?? length);
            // Follows the pointer while it drags something
            const path = events.slice(i + 1).filter(other => other.type === 'pointer' && other.time < to);
            let at = pointer;
            let since = from;
            for (const step of [...path, null]) {
                const until = step?.time ?? to;
                const target = step?.type === 'pointer' ? place(step.x, step.y) : at;
                const shape = `\\p1\\c${TOUCH}\\alpha&H70&\\3c&HFFFFFF&\\bord2}${CIRCLE}`;
                show(4, since, until, `{${travel(at, target, until - since)}${shape}`);
                [at, since] = [target, until];
            }
        } else if (event.type === 'touch' && event.x !== undefined && event.y !== undefined) {
            const { finger } = event;
            const next = events.slice(i + 1).find(other => other.type === 'touch' && other.finger === finger);
            const is_moving = next?.type === 'touch' && next.x !== undefined && next.y !== undefined;
            // A tap would be over too soon to see it
            const to = next ? Math.max(next.time, is_moving ? 0 : from + 0.3) : length;
            const at = place(event.x, event.y);
            const target = is_moving ? place(next.x, next.y) : at;
            const shape = `\\p1\\c${TOUCH}\\1a&H50&\\3c&HFFFFFF&\\bord4\\fscx120\\fscy120}${CIRCLE}`;
            show(6, from, to, `{${travel(at, target, to - from)}${shape}`);
        }
    }
}

function size_of(panels: Panel[]) {
    const { x, y, width, height } = panels.at(-1)!.area;
    return { width: x + width, height: y + height + BAR_HEIGHT };
}

/** Returns null if there are no frames. */
function load(recording: Recording, area: Area, label = ''): Panel | null {
    const { frames_dir, problem } = recording;
    if (!existsSync(frames_dir)) return null;
    const files = readdirSync(frames_dir)
        .filter(name => name.endsWith('.png'))
        .sort();
    const events_file = join(frames_dir, 'events.json');
    // Without events the shell was killed, maybe while it was writing the last frames
    const was_killed = !existsSync(events_file);
    if (was_killed) files.splice(-3);
    if (files.length === 0) return null;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const events = was_killed ? [] : (JSON.parse(readFileSync(events_file, 'utf8')) as RecordedEvent[]);

    // Frames are named after when they were taken, in microseconds
    const start = parseInt(files[0], 10);
    const seconds = (time: number) => Math.max(0, (time - start) / 1e6);
    for (const event of events) event.time = seconds(event.time);
    const frames = files.map(file => ({ file, time: seconds(parseInt(file, 10)) }));
    return {
        label,
        area,
        frames_dir,
        frames,
        events,
        length: Math.max(events.at(-1)?.time ?? 0, frames.at(-1)!.time),
        problem,
    };
}

/** Lets the faster side wait at each step, so that both do the same at the same time. */
function synchronize(panels: Panel[]) {
    const steps = panels.map(({ events }) => events.filter(({ type }) => type === 'step' || type === 'end'));
    const name = (event?: RecordedEvent) => (event?.type === 'step' ? event.text : event?.type);
    const [before, after] = steps;
    let common = before.findIndex((step, i) => name(step) !== name(after[i]));
    if (common === -1) common = before.length;

    const starts = steps.map(events => [0].concat(events.slice(0, common).map(({ time }) => time)));
    const common_starts = [0];
    for (let i = 1; i <= common; i += 1) {
        common_starts.push(common_starts[i - 1] + Math.max(...starts.map(times => times[i] - times[i - 1])));
    }
    for (const [side, panel] of panels.entries()) {
        const times = starts[side];
        const move = (time: number) => {
            const i = times.findLastIndex(start => start <= time);
            return common_starts[i] + time - times[i];
        };
        for (const item of [...panel.frames, ...panel.events]) item.time = move(item.time);
        panel.length = move(panel.length);
    }
}

/** Covers what is above and below monitors of different heights, where the pictures have random pixels. */
function cover_gaps(events: RecordedEvent[], length: number): string[] {
    const screens = events.filter(event => event.type === 'screen');
    return screens.flatMap(({ time, height: bottom, monitors }, i) => {
        const during = `between(t,${time},${(screens[i + 1]?.time ?? length) - 0.001})`;
        return monitors.flatMap(({ x, y, width, height }) => {
            const above = { y: 0, height: y };
            const below = { y: y + height, height: bottom - y - height };
            return [above, below]
                .filter(gap => gap.height > 0)
                .map(gap => {
                    const box = `x=${x}:y=${gap.y}:w=${width}:h=${gap.height}`;
                    return `drawbox=${box}:color=${BACKGROUND}:t=fill:enable='${during}'`;
                });
        });
    });
}

async function run_ffmpeg(args: string[], cwd: string) {
    const encoding = promisify(execFile)('ffmpeg', args, { cwd });
    const stop = () => encoding.child.kill('SIGKILL');
    process.once('exit', stop);
    await encoding.finally(() => process.off('exit', stop));
}

async function render(panels: Panel[], video: string, text: VideoText) {
    const length = Math.max(...panels.map(panel => panel.length)) + END;
    const { width, height } = size_of(panels);
    const { frames_dir } = panels[0];
    writeFileSync(join(frames_dir, 'overlay.ass'), make_subtitles(panels, text, length));

    const inputs = panels.flatMap(({ frames_dir, frames }) => {
        const list = frames.map(({ file, time }, i) => {
            return `file '${file}'\nduration ${(frames[i + 1]?.time ?? length) - time}\n`;
        });
        // ffmpeg ignores the duration of the last entry
        list.push(`file '${frames.at(-1)!.file}'\n`);
        const list_file = join(frames_dir, 'frames.txt');
        writeFileSync(list_file, list.join(''));
        // Without this, the video is empty for a while whenever the size of the pictures changes
        return ['-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', list_file];
    });
    const screens = panels.map(({ area, events }, i) => {
        const size = `${area.width}:${area.height}`;
        // Monitors of different sizes have to fit into one video
        const scale = `scale=${size}:force_original_aspect_ratio=decrease:flags=lanczos`;
        const pad = `pad=${size}:-1:-1:eval=frame:color=${BACKGROUND}`;
        // A picture is converted before it is repeated, which is a lot faster
        const filters = [...cover_gaps(events, length), scale, pad, 'setsar=1', 'format=yuv420p', 'fps=30'];
        return `[${i}]${filters.join(',')}[screen${i}]`;
    });
    const layers = panels.map(({ area }, i) => `[layer${i}][screen${i}]overlay=${area.x}:${area.y}[layer${i + 1}]`);
    const canvas = `color=${BACKGROUND}:size=${width}x${height}:rate=30[layer0]`;
    const filter = [...screens, canvas, ...layers, `[layer${panels.length}]ass=overlay.ass`].join(';');

    mkdirSync(dirname(video), { recursive: true });
    const output = ['-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', `${length}`, resolve(video)];
    let problem: unknown;
    for (const encoder of H264_ENCODERS) {
        const args = ['-y', '-v', 'error', ...inputs, '-filter_complex', filter, ...encoder, ...output];
        try {
            // The second one is only needed if the first one fails
            // oxlint-disable-next-line no-await-in-loop
            await run_ffmpeg(args, frames_dir);
            console.log(`Saved a recording to ${video}`);
            return;
        } catch (error) {
            problem = error;
        }
    }
    console.log(`Couldn't save a recording: ${problem}`);
}

/** Turns the recording of a test into a video, if there is one. */
export async function save_video(recording: Recording, video: string, text: VideoText) {
    const panel = load(recording, SINGLE);
    if (panel) await render([panel], video, text);
}

/** Shows the same test with two builds, side by side. */
export async function save_comparison(before: Recording, after: Recording, video: string, text: VideoText) {
    const panels = [load(before, SIDE_BY_SIDE[0], 'Before'), load(after, SIDE_BY_SIDE[1], 'After')];
    const recorded = panels.filter(panel => panel !== null);
    if (recorded.length < 2) return;
    const is_wide = recorded.some(({ events }) =>
        events.some(event => event.type === 'screen' && event.width / event.height > WIDE),
    );
    if (is_wide) for (const [i, panel] of recorded.entries()) panel.area = ONE_BELOW_THE_OTHER[i]!;
    synchronize(recorded);
    await render(recorded, video, text);
}
