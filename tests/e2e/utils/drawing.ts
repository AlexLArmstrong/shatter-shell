export type Color = readonly [red: number, green: number, blue: number];

/** They're as different as possible, also from the background and from GNOME's blue buttons. */
const COLORS: Color[] = [
    [251, 128, 131],
    [18, 240, 222],
    [178, 150, 255],
    [254, 200, 75],
    [149, 187, 70],
    [57, 181, 255],
    [249, 182, 252],
    [194, 99, 0],
    [0, 151, 117],
    [92, 70, 167],
    [118, 238, 165],
    [158, 43, 54],
    [213, 215, 137],
    [230, 152, 37],
    [136, 106, 207],
    [56, 199, 137],
    [202, 84, 90],
    [86, 147, 43],
    [4, 134, 211],
    [176, 91, 170],
    [48, 108, 0],
    [218, 135, 222],
    [18, 107, 71],
    [135, 52, 130],
];

export function pick_color(used: (Color | null)[]): Color {
    return COLORS.find(color => !used.includes(color)) ?? COLORS[used.length % COLORS.length]!;
}
