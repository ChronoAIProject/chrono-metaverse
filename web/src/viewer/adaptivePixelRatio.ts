/** Raises spatial sampling in an opted-in scene while the foreground frame cadence allows it. */
export class AdaptivePixelRatio {
  private native = 1;
  private target = 1;
  private ratio = 1;
  private highTarget = 1;
  private highAt = 0;
  private previous = NaN;
  private elapsed = 0;
  private frames = 0;
  private late = 0;
  private referenceMs = 1000 / 60;
  private retryAt = 0;
  private nativeLateFraction = 0;
  private moderateWindows = 0;

  configure(enabled: boolean, native: number, width: number, height: number): number | undefined {
    let target = native;
    if (enabled && native === 1) {
      const pixels = width * height;
      const budget = 2_400_000;
      // Eighth steps use the available pixels without resizing for tiny layout changes.
      const affordable = Math.floor(8 * Math.sqrt(budget / pixels)) / 8;
      if (affordable >= 1.25) target = Math.min(1.5, affordable);
    }
    // A 2× canvas resolves thin branches and railing edges on a 1× display.
    // Keep the larger trial inside the measured five-megapixel framebuffer.
    const highTarget = target > native && 4 * width * height <= 5_000_000 ? 2 : target;
    if (this.native === native && this.target === target && this.highTarget === highTarget) return;
    const old = this.ratio;
    this.native = native;
    this.target = target;
    this.highTarget = highTarget;
    this.highAt = 0;
    this.retryAt = 0;
    this.moderateWindows = 0;
    this.nativeLateFraction = 0;
    this.resetWindow();
    this.ratio = native;
    return old === native ? undefined : native;
  }

  frame(now: number, visible: boolean): number | undefined {
    if (this.native === this.target) return;
    const boosted = this.ratio > this.native;
    const delta = now - this.previous;
    this.previous = now;
    if (!visible || delta > 100) {
      this.moderateWindows = 0;
      this.resetWindow();
      if (boosted) return this.lower(now);
      return;
    }
    if (!(delta > 0)) return;
    this.elapsed += delta;
    this.frames++;
    const lateMs = boosted ? Math.min(20, this.referenceMs * 1.25) : 20;
    if (delta > lateMs) this.late++;
    if (this.elapsed < (boosted ? 600 : 1300)) return;

    const average = this.elapsed / this.frames;
    const lateFraction = this.late / this.frames;
    this.resetWindow();
    const stable = average < 1000 / 57 && lateFraction < 0.05;
    if (boosted) {
      const missedBudget = lateFraction > Math.max(0.13, this.nativeLateFraction + 0.09);
      if (average > this.referenceMs / 0.9 || missedBudget) {
        if (this.ratio > this.target) {
          this.highAt = now + 30000;
          this.ratio = this.target;
          return this.ratio;
        }
        return this.lower(now);
      }
      if (!stable) this.highAt = Math.max(this.highAt, now + 4800);
      if (
        stable &&
        this.referenceMs < 1000 / 57 &&
        now >= this.highAt &&
        this.ratio < this.highTarget
      ) {
        this.ratio = this.highTarget;
        return this.ratio;
      }
    } else {
      // A moderately paced native view can be limited by scene submission.
      // Require consecutive windows before testing the cost of extra pixels.
      this.moderateWindows =
        average < 1000 / 47 && lateFraction < 0.36 ? this.moderateWindows + 1 : 0;
      if (now >= this.retryAt && (stable || this.moderateWindows >= 3)) {
        this.referenceMs = average;
        this.nativeLateFraction = stable ? 0 : lateFraction;
        this.ratio = this.target;
        this.highAt = Math.max(this.highAt, now + 4800);
        this.moderateWindows = 0;
        return this.target;
      }
    }
  }

  private resetWindow(): void {
    this.previous = NaN;
    this.elapsed = 0;
    this.frames = 0;
    this.late = 0;
  }

  private lower(now: number): number {
    this.ratio = this.native;
    this.retryAt = now + 6000;
    return this.native;
  }
}
