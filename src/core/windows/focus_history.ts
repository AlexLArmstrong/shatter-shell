export class FocusHistory {
    private current_: WindowId | null = null;

    private previous_: WindowId | null = null;

    private readonly last_on_workspace = new Map<number, WindowId>();

    get current(): WindowId | null {
        return this.current_;
    }

    get previous(): WindowId | null {
        return this.previous_;
    }

    is_current(id: WindowId): boolean {
        return this.current_ === id;
    }

    focused(id: WindowId, workspace: number) {
        this.last_on_workspace.set(workspace, id);

        if (!this.is_current(id)) {
            this.previous_ = this.current_;
            this.current_ = id;
        }
    }

    restart_from(id: WindowId) {
        this.previous_ = null;
        this.current_ = id;
    }

    clear() {
        this.previous_ = null;
        this.current_ = null;
    }

    forget(id: WindowId) {
        if (this.previous_ === id) {
            this.previous_ = null;
        } else if (this.is_current(id)) {
            this.current_ = this.previous_;
            this.previous_ = null;
        }

        for (const [workspace, last] of this.last_on_workspace) {
            if (last === id) this.last_on_workspace.delete(workspace);
        }
    }

    last_on(workspace: number): WindowId | null {
        return this.last_on_workspace.get(workspace) ?? null;
    }

    previous_to(id: WindowId): WindowId | null {
        for (const candidate of this.recent()) {
            if (candidate !== id) return candidate;
        }
        return null;
    }

    recent(): WindowId[] {
        const recent = [];
        if (this.current_ !== null) recent.push(this.current_);
        if (this.previous_ !== null) recent.push(this.previous_);
        return recent;
    }
}
