export enum Style {
    light = 'light',
    lightHc = 'lightHc',
    dark = 'dark',
    darkHc = 'darkHc',
}

export function style_of(dark: boolean, high_contrast: boolean): Style {
    if (dark) return high_contrast ? Style.darkHc : Style.dark;
    return high_contrast ? Style.lightHc : Style.light;
}
