export class FocusHistory<Id, Workspace = number> {
    private current_: Id | null = null;

    private previous_: Id | null = null;

    private readonly last_on_workspace = new Map<Workspace, Id>();

    constructor(private readonly eq: (a: Id, b: Id) => boolean) {}

    get current(): Id | null {
        return this.current_;
    }

    get previous(): Id | null {
        return this.previous_;
    }

    is_current(id: Id): boolean {
        return this.current_ !== null && this.eq(this.current_, id);
    }

    focused(id: Id, workspace: Workspace) {
        this.last_on_workspace.set(workspace, id);

        if (!this.is_current(id)) {
            this.previous_ = this.current_;
            this.current_ = id;
        }
    }

    restart_from(id: Id) {
        this.previous_ = null;
        this.current_ = id;
    }

    clear() {
        this.previous_ = null;
        this.current_ = null;
    }

    forget(id: Id) {
        if (this.previous_ !== null && this.eq(this.previous_, id)) {
            this.previous_ = null;
        } else if (this.is_current(id)) {
            this.current_ = this.previous_;
            this.previous_ = null;
        }

        for (const [workspace, last] of this.last_on_workspace) {
            if (this.eq(last, id)) this.last_on_workspace.delete(workspace);
        }
    }

    last_on(workspace: Workspace): Id | null {
        return this.last_on_workspace.get(workspace) ?? null;
    }

    previous_to(id: Id): Id | null {
        for (const candidate of this.recent()) {
            if (!this.eq(candidate, id)) return candidate;
        }
        return null;
    }

    recent(): Id[] {
        const recent = [];
        if (this.current_ !== null) recent.push(this.current_);
        if (this.previous_ !== null) recent.push(this.previous_);
        return recent;
    }
}
