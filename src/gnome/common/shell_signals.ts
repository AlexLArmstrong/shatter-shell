import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import type { Signals } from '../../core/common/signals.js';

/** The connections to GNOME's signals, which are all disconnected when the extension is disabled */
export type ShellSignals = Signals<GObject.Object | Misc.signals.EventEmitter>;
