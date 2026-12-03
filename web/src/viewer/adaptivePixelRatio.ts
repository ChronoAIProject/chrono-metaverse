/** Raises spatial sampling in an opted-in scene while the foreground frame cadence allows it. */
export class AdaptivePixelRatio {
  private native = 1;
  private target = 1;
  private ratio = 1;
  private highTarget = 1;
  private nativeDetailTrial = false;
  private extraNativeDetail = false;
  private highAt = 0;
  private stableHighMs = 0;
  private previous = NaN;
  private elapsed = 0;
  private frames = 0;
  private late = 0;
  private referenceMs = 1000 / 60;
  private retryAt = 0;
  private nativeLateFraction = 0;
  private moderateWindows = 0;

  get allowsExtraMapDetail(): boolean {
    return this.ratio > this.native || this.extraNativeDetail;
  }

  configure(enabled: boolean, native: number, width: number, height: number): number | undefined {
    let target = native;
    let highTarget = native;
    if (enabled && native === 1) {
      const pixels = width * height;
      const budget = 2_400_000;
      // Eighth steps use the available pixels without resizing for tiny layout changes.
      const affordable = Math.floor(8 * Math.sqrt(budget / pixels)) / 8;
      if (affordable >= 1.25) target = Math.min(1.5, affordable);
      const sustained = Math.floor(8 * Math.sqrt(5_000_000 / pixels)) / 8;
      // A small fractional increase can soften a native edge in the browser's downsample.
      // Reserve the sustained trial for a visibly different sampling density.
      highTarget = sustained >= 1.5 ? Math.min(2, sustained) : target;
    }
    const nativeDetailTrial = enabled && highTarget === native;
    if (
      this.native === native &&
      this.target === target &&
      this.highTarget === highTarget &&
      this.nativeDetailTrial === nativeDetailTrial
    )
      return;
    this.nativeDetailTrial = nativeDetailTrial;
    this.extraNativeDetail = false;
    const old = this.ratio;
    this.native = native;
    this.target = target;
    this.highTarget = highTarget;
    this.highAt = 0;
    this.stableHighMs = 0;
    this.retryAt = 0;
    this.moderateWindows = 0;
    this.nativeLateFraction = 0;
    this.resetWindow();
    this.ratio = native;
    return old === native ? undefined : native;
  }

  frame(now: number, visible: boolean): number | undefined {
    if (this.native === this.highTarget && !this.nativeDetailTrial) return;
    const wideTrial = this.target === this.native;
    const boosted = this.allowsExtraMapDetail;
    const delta = now - this.previous;
    this.previous = now;
    if (!visible || delta > 100) {
      this.moderateWindows = 0;
      this.stableHighMs = 0;
      this.resetWindow();
      if (boosted) return this.lower(now);
      return;
    }
    if (!(delta > 0)) return;
    this.elapsed += delta;
    this.frames++;
    const lateMs = boosted ? Math.min(20, this.referenceMs * 1.25) : 20;
    if (delta > lateMs) this.late++;
    // A large viewport without an intermediate tier needs sustained native headroom.
    const nativeWindow = wideTrial ? 6100 : 1300;
    if (this.elapsed < (boosted ? 600 : nativeWindow)) return;

    const windowMs = this.elapsed;
    const average = windowMs / this.frames;
    const lateFraction = this.late / this.frames;
    this.resetWindow();
    const stable = average < 1000 / 57 && lateFraction < 0.05;
    if (boosted) {
      const missedBudget = lateFraction > Math.max(0.13, this.nativeLateFraction + 0.09);
      if (average > this.referenceMs / 0.9 || missedBudget) {
        if (this.ratio > this.target) {
          // After a sustained high-resolution run, a brief hitch only needs one
          // healthy native window before retrying. A failed trial keeps the long backoff.
          const recoveredBefore = wideTrial && this.stableHighMs >= 12000;
          this.highAt = now + (recoveredBefore ? nativeWindow : 30000);
          this.stableHighMs = 0;
          this.ratio = this.target;
          return this.ratio;
        }
        return this.lower(now);
      }
      if (wideTrial && this.ratio > this.native) {
        this.stableHighMs = stable ? this.stableHighMs + windowMs : 0;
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
      const ready = wideTrial ? stable && now >= this.highAt : stable || this.moderateWindows >= 3;
      if (now >= this.retryAt && ready) {
        this.referenceMs = average;
        this.nativeLateFraction = stable ? 0 : lateFraction;
        // A view without an affordable supersampling tier can still resolve more terrain.
        if (this.nativeDetailTrial) {
          this.extraNativeDetail = true;
          return;
        }
        this.ratio = wideTrial ? this.highTarget : this.target;
        this.highAt = Math.max(this.highAt, now + 4800);
        this.moderateWindows = 0;
        return this.ratio;
      }
    }
  }

  private resetWindow(): void {
    this.previous = NaN;
    this.elapsed = 0;
    this.frames = 0;
    this.late = 0;
  }

  private lower(now: number): number | undefined {
    const ratioChanged = this.ratio !== this.native;
    this.extraNativeDetail = false;
    this.ratio = this.native;
    this.retryAt = now + 6000;
    return ratioChanged ? this.native : undefined;
  }
}
