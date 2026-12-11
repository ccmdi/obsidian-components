/** An idempotent owner. Registering after disposal releases immediately; its report tells whoever shows its errors of one raised in its care. */
export class Lifetime {
    readonly controller = new AbortController();
    private disposers = new Set<() => void>();
    get disposed(): boolean {
        return this.controller.signal.aborted;
    }
    get signal(): AbortSignal {
        return this.controller.signal;
    }

    constructor(readonly report: (error: unknown) => void = console.error) {}

    own(dispose: () => void): () => void {
        let active = true;
        const release = () => {
            if (!active) return;
            active = false;
            this.disposers.delete(release);
            try {
                dispose();
            } catch (error) {
                this.report(error);
            }
        };
        if (this.disposed) release();
        else this.disposers.add(release);
        return release;
    }

    child(report = this.report): Lifetime {
        const child = new Lifetime(report);
        const detach = this.own(() => child.dispose());
        child.own(detach);
        return child;
    }

    dispose(): void {
        if (this.disposed) return;
        this.controller.abort();
        for (const release of [...this.disposers].reverse()) release();
    }
}
