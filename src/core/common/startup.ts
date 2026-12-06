export class Startup {
    starting: boolean = true;

    finish() {
        this.starting = false;
    }
}
