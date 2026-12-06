export type Result<T> = Ok<T> | Err;

export interface Ok<T> {
    ok: true;
    value: T;
}

export interface Err {
    ok: false;
    why: string;
}

export function Ok<T>(value: T): Result<T> {
    return { ok: true, value };
}

export function Err(why: string): Err {
    return { ok: false, why };
}
