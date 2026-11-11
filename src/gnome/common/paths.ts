/** The directory that the extension is installed in, which holds extension.js, its stylesheets and its apps */
export function extension_path(): string {
    // This file is in gnome/common/, two levels below it
    return import.meta.url.split('://')[1]!.split('/').slice(0, -3).join('/');
}
