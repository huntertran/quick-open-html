export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** A page that reloads or a tab that moves to another group is gone for a moment. */
export const GRACE_MS = 1500;
/** Time for the first load, before any sign of the preview is expected. */
export const START_MS = 20000;

/**
 * Decides when a preview is over: its tab is closed AND no page holds the event connection. Two signals are needed,
 * because VS Code does not tell an extension which URL a browser tab shows, and a page can block the event script.
 */
export class PreviewLifetime {
  private tab = false;
  private connections = 0;
  private timer: unknown;
  private ended = false;
  /** Whether the page ever connected. If not, only the tab tells whether the preview is open. */
  everConnected = false;

  constructor(private readonly onEnd: () => void, private readonly timers: Timers = REAL_TIMERS) {
    this.schedule(START_MS);
  }

  get connected(): boolean {
    return this.connections > 0;
  }

  setTab(present: boolean): void {
    if (this.tab !== present) {
      this.tab = present;
      this.schedule(GRACE_MS);
    }
  }

  connect(): void {
    this.connections++;
    this.everConnected = true;
    this.schedule(GRACE_MS);
  }

  disconnect(): void {
    this.connections--;
    this.schedule(GRACE_MS);
  }

  dispose(): void {
    this.ended = true;
    this.timers.clear(this.timer);
  }

  private schedule(ms: number): void {
    this.timers.clear(this.timer);
    if (this.ended || this.tab || this.connections > 0) {
      return;
    }
    this.timer = this.timers.set(() => {
      this.ended = true;
      this.onEnd();
    }, ms);
  }
}
