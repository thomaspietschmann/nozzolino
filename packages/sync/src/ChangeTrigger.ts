/** Time between a save and the sync pass it causes; saves in between share that pass. */
export const SYNC_AFTER_CHANGE_MS = 1_500;

/**
 * Starts a sync shortly after a local change. The delay counts from the first change, so
 * continuous writing cannot postpone the sync forever.
 */
export class ChangeTrigger {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly sync: () => Promise<unknown>,
    private readonly delayMs = SYNC_AFTER_CHANGE_MS,
  ) {}

  schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      // A failed pass reports itself through the sync status.
      this.sync().catch(() => undefined);
    }, this.delayMs);
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
