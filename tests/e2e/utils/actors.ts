import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import type { TestWindow } from './window.js';

export type Point = [x: number, y: number];

export function center({ x, y, width, height }: Mtk.Rectangle): Point {
    return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

/** Finds visible actors. */
export function find_actors(
    matches: (actor: Clutter.Actor) => boolean,
    inside: Clutter.Actor = global.stage,
): Clutter.Actor[] {
    if (!inside.visible) return [];
    const found = matches(inside) ? [inside] : [];
    return found.concat(inside.get_children().flatMap(child => find_actors(matches, child)));
}

export function has_style_class(actor: Clutter.Actor, name: string): boolean {
    return actor instanceof St.Widget && (actor.style_class ?? '').split(' ').includes(name);
}

export function rect_of(actor: Clutter.Actor): Mtk.Rectangle {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return new Mtk.Rectangle({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    });
}

/** The text that an actor shows. */
export function text_of(actor: Clutter.Actor): string {
    return find_actors(() => true, actor)
        .map(child => (child instanceof Clutter.Text ? child.text : ''))
        .filter(Boolean)
        .join(' ');
}

function all_actors(inside: Clutter.Actor): Clutter.Actor[] {
    return [inside, ...inside.get_children().flatMap(all_actors)];
}

/** The tabs above a window, from left to right, including those of a hidden stack. */
function all_tabs_of({ frame: { x, y, width } }: TestWindow): Clutter.Actor[] {
    return all_actors(global.stage)
        .filter(actor => {
            if (!has_style_class(actor, 'shatter-shell-tab')) return false;
            const tab = rect_of(actor);
            return tab.y < y && tab.y + 2 * tab.height >= y && tab.x >= x && tab.x < x + width;
        })
        .sort((a, b) => rect_of(a).x - rect_of(b).x);
}

/** The tabs that are drawn above a window, from left to right. */
export function tabs_of(window: TestWindow): Clutter.Actor[] {
    return all_tabs_of(window).filter(tab => tab.mapped);
}

/** The height of a window's tab bar and the space below it, which is 0 if it isn't in a stack. */
export function tab_bar_height(window: TestWindow): number {
    const bar = all_tabs_of(window)[0]?.get_parent();
    return bar ? window.frame.y - rect_of(bar).y : 0;
}

export function workspace_thumbnails(): Mtk.Rectangle[] {
    return find_actors(actor => has_style_class(actor, 'workspace-thumbnail'))
        .map(rect_of)
        .sort((a, b) => a.x - b.x);
}
