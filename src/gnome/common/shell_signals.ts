import type { Misc } from '@girs/gnome-shell';
import type GObject from 'gi://GObject';

import type { Signals } from '../../core/common/signals.js';

export type ShellSignals = Signals<GObject.Object | Misc.signals.EventEmitter>;
