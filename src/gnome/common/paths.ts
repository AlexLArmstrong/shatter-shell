export function extension_path(): string {
    return import.meta.url.split('://')[1]!.split('/').slice(0, -3).join('/');
}
