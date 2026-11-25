import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import { adjustAnimationTime } from 'resource:///org/gnome/shell/misc/animationUtils.js';

/**
 * The names under which the extension adds transitions to window actors.
 *
 * Each part stops only its own, so that none cuts short another's, or GNOME's.
 */
export const transitions = {
    fade: 'shatter-fade',
    move: 'shatter-move',
} as const;

type Property = 'opacity' | 'scale_x' | 'scale_y' | 'translation_x' | 'translation_y';

const properties: Record<Property, { name: string; type: GObject.GType }> = {
    opacity: { name: 'opacity', type: GObject.TYPE_UINT },
    scale_x: { name: 'scale-x', type: GObject.TYPE_DOUBLE },
    scale_y: { name: 'scale-y', type: GObject.TYPE_DOUBLE },
    translation_x: { name: 'translation-x', type: GObject.TYPE_FLOAT },
    translation_y: { name: 'translation-y', type: GObject.TYPE_FLOAT },
};

const all: readonly Property[] = ['opacity', 'scale_x', 'scale_y', 'translation_x', 'translation_y'];

interface EaseParams {
    duration: number;
    mode: Clutter.AnimationMode;
    /** Runs once the transitions end, whether they completed or were stopped */
    on_stopped?: () => void;
}

/** Eases properties of the actor like `actor.ease()`, but under the transition name `name` */
export function ease_named(
    actor: Clutter.Actor,
    name: string,
    values: Partial<Record<Property, number>>,
    { duration, mode, on_stopped }: EaseParams,
) {
    stop_named(actor, name);

    const targets = all.flatMap(property => {
        const value = values[property];
        return value === undefined ? [] : [[property, value] as const];
    });

    // An actor that isn't drawn would never get to the end of the transitions
    duration = actor.mapped ? adjustAnimationTime(duration) : 0;
    if (duration <= 0) {
        for (const [property, value] of targets) actor[property] = value;
        on_stopped?.();
        return;
    }

    targets.forEach(([property, value], index) => {
        const transition = new Clutter.PropertyTransition({
            property_name: properties[property].name,
            interval: new Clutter.Interval({ value_type: properties[property].type }),
            duration,
            progress_mode: mode,
            remove_on_complete: true,
        });
        if (index === 0 && on_stopped) transition.connect('stopped', on_stopped);
        actor.add_transition(`${name}:${property}`, transition);
        transition.set_to(value);
    });
}

export function stop_named(actor: Clutter.Actor, name: string) {
    for (const property of all) actor.remove_transition(`${name}:${property}`);
}

export function is_easing(actor: Clutter.Actor, name: string): boolean {
    return all.some(property => actor.get_transition(`${name}:${property}`) !== null);
}
