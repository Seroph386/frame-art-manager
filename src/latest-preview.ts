/** Debounce edits and serialize renders; obsolete work must never update the preview. */
export class LatestPreview<Input, Output> {
  private generation = 0;
  private pending: { input: Input; generation: number } | null = null;
  private stopTimer: (() => void) | null = null;
  private running = false;
  private disposed = false;
  private readonly render: (input: Input) => Promise<Output>;
  private readonly success: (output: Output, input: Input) => void;
  private readonly failure: (error: unknown) => void;
  private readonly delay: number;
  private readonly scheduleTimer: (callback: () => void, ms: number) => () => void;
  constructor(
    render: (input: Input) => Promise<Output>,
    success: (output: Output, input: Input) => void,
    failure: (error: unknown) => void,
    delay = 250,
    scheduleTimer: (callback: () => void, ms: number) => () => void = (callback, ms) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
  ) {
    this.render = render;
    this.success = success;
    this.failure = failure;
    this.delay = delay;
    this.scheduleTimer = scheduleTimer;
  }

  schedule(input: Input): void {
    if (this.disposed) return;
    this.cancel();
    const generation = this.generation;
    this.stopTimer = this.scheduleTimer(() => {
      this.stopTimer = null;
      if (this.disposed || generation !== this.generation) return;
      this.pending = { input, generation };
      void this.drain();
    }, this.delay);
  }

  cancel(): void {
    this.generation++;
    this.stopTimer?.();
    this.stopTimer = null;
    this.pending = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private async drain(): Promise<void> {
    if (this.running || this.disposed || !this.pending) return;
    const request = this.pending;
    this.pending = null;
    this.running = true;
    try {
      const result = await this.render(request.input);
      if (!this.disposed && request.generation === this.generation) this.success(result, request.input);
    } catch (error) {
      if (!this.disposed && request.generation === this.generation) this.failure(error);
    } finally {
      this.running = false;
      void this.drain();
    }
  }
}
