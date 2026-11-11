import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { build_parts } from './build_parts.js';
import { Ext } from './ext.js';
import { Log } from './gnome/common/log.js';
import { Config } from './gnome/settings/config.js';

/** The extension, which is built once, and kept while the screen is locked */
let ext: Ext | null = null;

export default class ShatterShellExtension extends Extension {
    // oxlint-disable-next-line typescript/no-misused-promises typescript/strict-void-return
    override async enable() {
        Log.settings = this.getSettings();
        Log.info('enable');

        if (!ext) {
            const config = new Config();
            await config.reload();

            ext = new Ext(build_parts(config));
        }

        ext.enable(this);
    }

    override disable() {
        Log.info('disable');

        if (ext && !ext.disable()) return;

        Log.settings = null;
    }
}
