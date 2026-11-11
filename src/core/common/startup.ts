/** Whether the extension is still starting, while it adds the windows that were there already */
export class Startup {
    /** Whether it's still starting */
    starting: boolean = true;

    /** Ends the start, once the windows that were there already have been added */
    finish() {
        this.starting = false;
    }
}
