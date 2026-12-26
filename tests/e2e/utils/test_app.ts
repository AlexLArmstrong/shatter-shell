import type cairo from 'cairo';

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import System from 'system';

import type { Command } from './app.js';
import type { Color } from './drawing.js';

/**
 * The app that the tests' windows belong to. It runs outside of the shell, see `app.ts`.
 *
 * Its windows have a color of their own and show their name. F11 toggles fullscreen, like in a browser. If it's started
 * with a title and a color, it opens such a window instead of waiting for commands.
 */
const [application_id, only_title, only_color] = System.programArgs;
const application = new Gtk.Application({ application_id, flags: Gio.ApplicationFlags.NON_UNIQUE });

function reply(id: number) {
    print(JSON.stringify({ id }));
}

function open_window({ id, title, color, min_width, min_height }: Command & { action: 'open' }) {
    const window = new Gtk.ApplicationWindow({ application, title, default_width: 300, default_height: 200 });
    window.set_size_request(min_width, min_height);

    const name = `window-${id}`;
    window.add_css_class(name);
    const [red, green, blue] = color;
    const text = 0.3 * red + 0.6 * green + 0.1 * blue > 110 ? '#11111b' : '#ffffff';
    const style = new Gtk.CssProvider();
    style.load_from_string(`
        .${name} { background: rgb(${color.join(' ')}); color: ${text}; }
        .${name} headerbar { background: none; color: inherit; box-shadow: none; border: none; }
    `);
    Gtk.StyleContext.add_provider_for_display(window.get_display(), style, Gtk.STYLE_PROVIDER_PRIORITY_USER);

    // A label would give the window a minimum size
    const content = new Gtk.DrawingArea();
    let is_drawn = false;
    content.set_draw_func((_, context: cairo.Context, width, height) => {
        const layout = content.create_pango_layout(title);
        const size = Math.round(Math.min(44, width / 10, (0.8 * width) / title.length));
        layout.set_font_description(Pango.FontDescription.from_string(`Sans Bold ${size}px`));
        const [text_width, text_height] = layout.get_pixel_size();
        Gdk.cairo_set_source_rgba(context, content.get_color());
        context.moveTo((width - text_width) / 2, (height - text_height) / 2);
        PangoCairo.show_layout(context, layout);
        context.$dispose();
        if (!is_drawn && !only_title) reply(id);
        is_drawn = true;
    });
    window.set_child(content);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_, key) => {
        if (key !== Gdk.KEY_F11) return false;
        if (window.is_fullscreen()) window.unfullscreen();
        else window.fullscreen();
        return true;
    });
    window.add_controller(keys);
    window.present();
}

const commands = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0 }) });

function read_command() {
    commands.read_line_async(GLib.PRIORITY_DEFAULT_IDLE, null, (_, result) => {
        const [line] = commands.read_line_finish_utf8(result);
        if (line === null) {
            application.quit();
            return;
        }
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const command = JSON.parse(line) as Command;
        if (command.action === 'open') open_window(command);
        else reply(command.id);
        read_command();
    });
}

application.connect('activate', () => {
    if (only_title) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const color = JSON.parse(only_color!) as Color;
        open_window({ action: 'open', id: 0, title: only_title, color, min_width: 0, min_height: 0 });
        return;
    }
    application.hold();
    read_command();
});
application.run([]);
