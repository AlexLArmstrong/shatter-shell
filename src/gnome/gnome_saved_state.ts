import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { RebuildStep } from '../core/saved_state.js';
import type { Entity } from '../ecs.js';
import type { Ext } from '../extension.js';
import type { Forest } from '../forest.js';
import type { Fork } from '../fork.js';
import type { ExtensionSettings } from '../settings.js';
import type { GShatterWindow } from './g_shatter_window.js';
import type { GnomeForest } from './gnome_forest.js';

import {
    type SavedDisplays,
    type SavedFork,
    type SavedNode,
    type SavedPlace,
    type SavedRect,
    type SavedState,
    type SavedTree,
    type WindowId,
    parse_saved_state,
    prune,
    rebuild_steps,
    saved_state,
} from '../core/saved_state.js';
import { Log } from '../log.js';
import * as node from '../node.js';
import { Tags } from '../tags.js';

const { NodeKind } = node;

const sessionMode = Main.sessionMode as typeof Main.sessionMode & { isLocked?: boolean };

const KEY = 'ext-saved-state';

type Displays = Ext['displays'];
type IdOf = (entity: Entity) => WindowId;
type WindowOf = (id: WindowId) => GShatterWindow | null;

/** Keeps what the user arranged while the screen is locked */
export class GnomeSavedState {
    constructor(
        private readonly settings: ExtensionSettings,
        private readonly ext: Ext,
    ) {}

    /** Saves the arrangement if the screen is locking, and clears any earlier save otherwise */
    save() {
        const json = sessionMode.isLocked ? this.to_json() : '';
        this.settings.ext.set_string(KEY, json);
    }

    /** Starts auto-tiling, with the saved arrangement if there is one */
    restore() {
        const state = this.take();
        if (!state) {
            this.ext.gnome_auto_tiling.restore();
            return;
        }

        try {
            this.put_back(state);
        } catch (error) {
            if (error instanceof Error) Log.error(`Failed to restore the saved state: ${error.message}`);
            this.ext.gnome_auto_tiling.off({ persist: false });
            this.ext.gnome_auto_tiling.restore();
        }
    }

    private take(): SavedState | null {
        const state = parse_saved_state(this.settings.ext.get_string(KEY));
        this.settings.ext.set_string(KEY, '');
        return state;
    }

    private to_json(): string {
        try {
            return JSON.stringify(this.state());
        } catch (error) {
            if (error instanceof Error) Log.error(`Failed to save the state: ${error.message}`);
            return '';
        }
    }

    private state(): SavedState {
        const { ext } = this;
        const id_of: IdOf = entity => ext.ids.get(entity)!;
        const [trees, places] = ext.gnome_forest ? new TreeReader(ext.gnome_forest.forest, id_of).read(ext) : [[], []];

        return saved_state(
            trees,
            places,
            this.tagged(Tags.Floating, id_of),
            this.tagged(Tags.ForceTile, id_of),
            this.snapped(id_of),
            save_displays(ext.displays),
        );
    }

    private tagged(tag: Tags, id_of: IdOf): WindowId[] {
        return [...this.ext.windows.iter()].filter(([e]) => this.ext.contains_tag(e, tag)).map(([e]) => id_of(e));
    }

    private snapped(id_of: IdOf): WindowId[] {
        return [...this.ext.snapped.iter()].filter(([, snapped]) => snapped).map(([e]) => id_of(e));
    }

    private put_back(state: SavedState) {
        const window_of = this.window_lookup();
        this.restore_flags(state, window_of);
        this.ext.displays = load_displays(state.displays);

        if (this.settings.get_tile_by_default()) this.rebuild(state, window_of);
    }

    private window_lookup(): WindowOf {
        const windows = new Map<WindowId, GShatterWindow>();
        for (const [entity, win] of this.ext.windows.iter()) {
            const id = this.ext.ids.get(entity);
            if (id !== null) windows.set(id, win);
        }
        return id => windows.get(id) ?? null;
    }

    private restore_flags(state: SavedState, window_of: WindowOf) {
        const { ext } = this;
        for (const win of state.floating.map(window_of)) if (win) ext.add_tag(win.entity, Tags.Floating);
        for (const win of state.force_tiled.map(window_of)) if (win) ext.add_tag(win.entity, Tags.ForceTile);
        for (const win of state.snapped.map(window_of)) if (win) ext.snapped.insert(win.entity, true);
    }

    private rebuild(state: SavedState, window_of: WindowOf) {
        const { trees, places } = prune(state, id => {
            const win = window_of(id);
            return win !== null && !win.meta.minimized && win.is_tilable();
        });

        const builder = new TreeBuilder(this.ext.gnome_auto_tiling.start(), window_of, this.settings.get_smart_gaps());
        builder.build(trees, places);
        this.ext.gnome_auto_tiling.tile_open_windows();
    }
}

/** Reads the trees' shape, and where minimized windows return to */
class TreeReader {
    private readonly ids = new Map<Fork, number>();

    constructor(
        private readonly forest: Forest,
        private readonly id_of: IdOf,
    ) {}

    read(ext: Ext): [SavedTree[], SavedPlace[]] {
        const trees = this.trees();
        const places = [...ext.windows.values()].flatMap(win => this.place(win) ?? []);
        return [trees, places];
    }

    private trees(): SavedTree[] {
        const trees: SavedTree[] = [];
        for (const [entity, [monitor, workspace]] of this.forest.toplevel.values()) {
            const fork = this.forest.forks.get(entity);
            if (fork) trees.push({ monitor, workspace, root: this.fork(fork) });
        }
        return trees;
    }

    private fork(fork: Fork): SavedFork {
        const id = this.ids.size;
        this.ids.set(fork, id);
        const length = fork.length();
        return {
            id,
            horizontal: fork.is_horizontal(),
            ratio: length > 0 ? fork.length_left / length : 0.5,
            left: this.node(fork.left),
            right: fork.right && this.node(fork.right),
        };
    }

    private node({ inner }: node.Node): SavedNode {
        switch (inner.kind) {
            case NodeKind.WINDOW:
                return { window: this.id_of(inner.entity) };
            case NodeKind.STACK:
                const active = this.forest.stacks.get(inner.idx)?.active ?? inner.entities[0]!;
                return { stack: inner.entities.map(this.id_of), active: this.id_of(active) };
            case NodeKind.FORK:
                return { fork: this.fork(this.forest.forks.get(inner.entity)!) };
        }
    }

    private place(win: GShatterWindow): SavedPlace | null {
        if (!win.was_attached_to) return null;
        const [entity, attachment] = win.was_attached_to;
        const fork = this.forest.forks.get(entity);
        const id = fork ? this.ids.get(fork) : undefined;
        if (!fork || id === undefined) return null;

        const window = this.id_of(win.entity);
        if (typeof attachment === 'boolean') return { window, fork: id, left: attachment, stacked: false };

        const in_stack = (side: node.Node | null) =>
            side?.inner.kind === NodeKind.STACK && side.inner.idx === attachment;
        if (in_stack(fork.left)) return { window, fork: id, left: true, stacked: true };
        if (in_stack(fork.right)) return { window, fork: id, left: false, stacked: true };
        return null;
    }
}

/** Builds saved trees again through the forest's own attach operations */
class TreeBuilder {
    private readonly forks = new Map<number, Fork>();
    private readonly shapes: Array<[Fork, Clutter.Orientation, number]> = [];
    private readonly roots: Fork[] = [];

    constructor(
        private readonly gnome_forest: GnomeForest,
        private readonly window_of: WindowOf,
        private readonly smart_gaps: boolean,
    ) {}

    build(trees: SavedTree[], places: SavedPlace[]) {
        for (const tree of trees) {
            for (const step of rebuild_steps(tree)) this.step(tree, step);
        }

        for (const [fork, orientation, ratio] of this.shapes) fork.restore(orientation, ratio);
        for (const root of this.roots) this.gnome_forest.tile(root, root.area.copy());
        for (const place of places) this.place(place);
    }

    private step(tree: SavedTree, step: RebuildStep) {
        const win = this.window_of(step.kind === 'stack' ? step.onto : step.window);
        if (!win) return;

        switch (step.kind) {
            case 'start':
                return this.start(tree, win, step.fork);
            case 'split':
                return this.split(win, step);
            case 'stack':
                return this.stack(win, step);
        }
    }

    private start(tree: SavedTree, win: GShatterWindow, id: number) {
        this.gnome_forest.attach_to_monitor(win, [tree.monitor, tree.workspace], this.smart_gaps);
        const fork = this.gnome_forest.get_parent_fork(win.entity);
        if (!fork) return;

        this.forks.set(id, fork);
        this.roots.push(fork);
    }

    private split(win: GShatterWindow, step: Extract<RebuildStep, { kind: 'split' }>) {
        const onto = this.window_of(step.onto);
        const orientation = step.horizontal ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL;
        if (!onto || !this.gnome_forest.attach_to_window(onto, win, { orientation, swap: false })) return;

        const fork = this.gnome_forest.get_parent_fork(win.entity);
        if (!fork) return;

        this.forks.set(step.fork, fork);
        this.shapes.push([fork, orientation, step.ratio]);
    }

    private stack(win: GShatterWindow, step: Extract<RebuildStep, { kind: 'stack' }>) {
        this.gnome_forest.create_stack(win);
        for (const tab of step.windows.map(this.window_of)) {
            if (tab) this.gnome_forest.attach_to_window(win, tab, { auto: 0 });
        }
        this.activate(step.active);
    }

    private activate(id: WindowId) {
        const active = this.window_of(id);
        const stack = active && this.gnome_forest.find_stack(active.entity);
        if (active && stack) this.gnome_forest.forest.stacks.get(stack[1].inner.idx)?.activate(active.entity);
    }

    private place(place: SavedPlace) {
        const fork = this.forks.get(place.fork);
        const win = this.window_of(place.window);
        if (!fork || !win) return;

        const side = place.left ? fork.left : fork.right;
        if (!place.stacked) win.was_attached_to = [fork.entity, place.left];
        else if (side?.inner.kind === NodeKind.STACK) win.was_attached_to = [fork.entity, side.inner.idx];
    }
}

const save_rect = (rect: Mtk.Rectangle): SavedRect => [rect.x, rect.y, rect.width, rect.height];
const load_rect = ([x, y, width, height]: SavedRect) => new Mtk.Rectangle({ x, y, width, height });

function save_displays([primary, monitors]: Displays): SavedDisplays {
    return [primary, [...monitors].map(([id, { area, ws }]) => [id, { area: save_rect(area), ws: save_rect(ws) }])];
}

function load_displays([primary, monitors]: SavedDisplays): Displays {
    return [primary, new Map(monitors.map(([id, { area, ws }]) => [id, { area: load_rect(area), ws: load_rect(ws) }]))];
}
