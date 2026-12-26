import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import MetaTest from 'gi://MetaTest';

/** The monitor is unplugged when the returned object is destroyed or garbage collected. */
export function plug_in_monitor(width: number, height: number): MetaTest.TestMonitor {
    try {
        return MetaTest.TestMonitor.new(global.context, width, height, 60);
    } catch (cause) {
        throw new Error("Couldn't plug in a monitor. Is Mutter's test library installed? See the README.", { cause });
    }
}

/** What GNOME's display settings change. */
export interface MonitorSetting {
    connector: string;
    mode: string;
    /** Before it is rotated or scaled. */
    width: number;
    height: number;
    x: number;
    y: number;
    scale: number;
    /** 0 is unrotated, 1 is rotated by 90 degrees. */
    transform: number;
    primary: boolean;
}

function call(method: string, parameters: GLib.Variant | null): Promise<GLib.Variant> {
    const name = 'org.gnome.Mutter.DisplayConfig';
    return new Promise((resolve, reject) => {
        const path = '/org/gnome/Mutter/DisplayConfig';
        Gio.DBus.session.call(
            name,
            path,
            name,
            method,
            parameters,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (_, result) => {
                try {
                    resolve(Gio.DBus.session.call_finish(result));
                } catch (error) {
                    reject(error);
                }
            },
        );
    });
}

type Mode = [id: string, width: number, height: number, ...unknown[]];
type Monitor = [spec: [connector: string, ...string[]], modes: Mode[], properties: unknown];
type LogicalMonitor = [x: number, y: number, scale: number, transform: number, primary: boolean, specs: string[][]];
type NewLogicalMonitor = [number, number, number, number, boolean, [string, string, Record<string, GLib.Variant>][]];

/** Changes the monitors like GNOME's display settings do, and leaves it to `change` to update them in place. */
export async function configure_monitors(change: (monitors: MonitorSetting[]) => void) {
    const state = await call('GetCurrentState', null);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const [serial, monitors, logical_monitors] = state.recursiveUnpack() as [number, Monitor[], LogicalMonitor[]];

    const settings = logical_monitors.map(([x, y, scale, transform, primary, [spec]]): MonitorSetting => {
        const connector = spec![0]!;
        const [mode, width, height] = monitors.find(([[other]]) => other === connector)![1][0]!;
        return { connector, mode, width, height, x, y, scale, transform, primary };
    });
    settings.sort((a, b) => a.x - b.x);
    change(settings);

    const temporary = 1;
    const parameters = new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [
        serial,
        temporary,
        settings.map(({ x, y, scale, transform, primary, connector, mode }): NewLogicalMonitor => {
            return [x, y, scale, transform, primary, [[connector, mode, {}]]];
        }),
        {},
    ]);
    await call('ApplyMonitorsConfig', parameters);
}
