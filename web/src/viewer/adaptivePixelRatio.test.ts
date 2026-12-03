import { describe, expect, it } from 'vitest';
import { AdaptivePixelRatio } from './adaptivePixelRatio';

function run(scale: AdaptivePixelRatio, time: number, interval: number, frames: number) {
  const changes: number[] = [];
  for (let i = 0; i < frames; i++) {
    time += interval;
    const ratio = scale.frame(time, true);
    if (ratio !== undefined) changes.push(ratio);
  }
  return { time, changes };
}

describe('optional supersampling', () => {
  it('requires a stable native cadence, drops under load and waits before retrying', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1390, 747);
    let sample = run(scale, 0, 25, 100);
    expect(sample.changes).toEqual([]);
    sample = run(scale, sample.time, 1000 / 60, 180);
    expect(sample.changes).toEqual([1.5]);
    sample = run(scale, sample.time, 25, 60);
    expect(sample.changes).toEqual([1]);
    sample = run(scale, sample.time, 1000 / 60, 200);
    expect(sample.changes).toEqual([]);
    sample = run(scale, sample.time, 1000 / 60, 330);
    expect(sample.changes).toEqual([1.5]);
    expect(scale.frame(sample.time + 120, true)).toBe(1);
  });

  it('restores display density on resize, scene changes and tab suspension', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1390, 747);
    let sample = run(scale, 0, 16, 100);
    expect(sample.changes).toEqual([1.5]);
    expect(scale.configure(true, 1, 2400, 1400)).toBe(1);
    expect(run(scale, sample.time, 16, 120).changes).toEqual([]);
    expect(scale.configure(true, 2, 690, 350)).toBe(2);
    expect(run(scale, sample.time, 16, 120).changes).toEqual([]);
    expect(scale.configure(true, 1, 690, 350)).toBe(1);
    sample = run(scale, 8000, 16, 100);
    expect(sample.changes).toEqual([1.5]);
    expect(scale.configure(true, 1, 690, 350)).toBeUndefined();
    expect(scale.frame(sample.time + 16, false)).toBe(1);
    expect(scale.configure(false, 1, 690, 350)).toBeUndefined();
    expect(run(scale, 20000, 16, 100).changes).toEqual([]);
  });

  it('tries extra pixels after a steady moderate cadence and compares with native misses', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1536, 801);
    let time = 0;
    const window = (frames: number, every: number) => {
      const changes: number[] = [];
      for (let i = 1; i <= frames; i++) {
        time += (i % every === 0 ? 2 : 1) * (1000 / 60);
        const ratio = scale.frame(time, true);
        if (ratio !== undefined) changes.push(ratio);
      }
      return changes;
    };
    // One missed refresh in six gives about 51 FPS at native resolution.
    expect(window(135, 6)).toEqual([]);
    expect(window(180, 6)).toEqual([1.375]);
    expect(window(180, 6)).toEqual([]);
    // A drop to 40 FPS at the higher pixel count sends this view back to native.
    expect(window(100, 2)).toEqual([1]);
    expect(window(140, 6)).toEqual([]);
  });

  it('tries 2× after sustained headroom and falls back to the intermediate density under load', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1536, 801);
    let sample = run(scale, 0, 1000 / 60, 420);
    expect(sample.changes).toEqual([1.375, 2]);
    // Restore a healthy cadence as soon as the larger framebuffer is released.
    for (let i = 0; i < 30; i++) {
      sample = run(scale, sample.time, 25, 1);
      if (sample.changes.length) break;
    }
    expect(sample.changes).toEqual([1.375]);
    sample = run(scale, sample.time, 1000 / 60, 600);
    expect(sample.changes).toEqual([]);
    expect(scale.frame(sample.time + 16, false)).toBe(1);
  });

  it('fits sustained sampling to the larger framebuffer', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1600, 900);
    expect(run(scale, 0, 1000 / 60, 600).changes).toEqual([1.25, 1.75]);
  });

  it('waits for sustained native headroom on a full HD canvas and backs off under load', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1920, 1017);
    let sample = run(scale, 0, 20, 1000);
    expect(sample.changes).toEqual([]);
    sample = run(scale, sample.time, 1000 / 60, 210);
    expect(sample.changes).toEqual([]);
    sample = run(scale, sample.time, 1000 / 60, 580);
    expect(sample.changes).toEqual([1.5]);
    sample = run(scale, sample.time, 25, 80);
    expect(sample.changes).toEqual([1]);
    expect(run(scale, sample.time, 1000 / 60, 1000).changes).toEqual([]);
    // This canvas can fit only a 1.25× buffer under the sustained budget.
    scale.configure(true, 1, 2160, 1440);
    expect(run(scale, 50000, 1000 / 60, 800).changes).toEqual([]);
    scale.configure(true, 2, 1920, 1017);
    expect(run(scale, 60000, 1000 / 60, 800).changes).toEqual([]);
  });

  it('retries a proven full HD tier after one healthy native window, and backs off if it fails', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1920, 1017);
    let sample = run(scale, 0, 1000 / 60, 1500);
    expect(sample.changes).toEqual([1.5]);
    sample = run(scale, sample.time, 25, 30);
    expect(sample.changes).toEqual([1]);
    sample = run(scale, sample.time, 1000 / 60, 300);
    expect(sample.changes).toEqual([]);
    sample = run(scale, sample.time, 1000 / 60, 100);
    expect(sample.changes).toEqual([1.5]);
    sample = run(scale, sample.time, 25, 44);
    expect(sample.changes).toEqual([1]);
    sample = run(scale, sample.time, 1000 / 60, 1400);
    expect(sample.changes).toEqual([]);
    expect(run(scale, sample.time, 1000 / 60, 550).changes).toEqual([1.5]);
  });

  it('protects the native cadence on high-refresh displays', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1390, 747);
    const fast = run(scale, 0, 1000 / 120, 200);
    expect(fast.changes).toEqual([1.5]);
    expect(run(scale, fast.time, 1000 / 90, 120).changes).toEqual([1]);
  });

  it('fits moderate desktop viewports in the same framebuffer budget', () => {
    const scale = new AdaptivePixelRatio();
    scale.configure(true, 1, 1390, 747);
    const small = run(scale, 0, 1000 / 60, 180);
    expect(small.changes).toEqual([1.5]);
    expect(scale.configure(true, 1, 1536, 801)).toBe(1);
    const stable = run(scale, small.time, 1000 / 60, 180);
    expect(stable.changes).toEqual([1.375]);
    expect(run(scale, stable.time, 25, 60).changes).toEqual([1]);
    expect(scale.configure(true, 1, 1600, 900)).toBeUndefined();
    const wider = run(scale, 12000, 1000 / 60, 180);
    expect(wider.changes).toEqual([1.25]);
    expect(scale.configure(true, 1, 1920, 1017)).toBe(1);
    expect(run(scale, wider.time, 1000 / 60, 180).changes).toEqual([]);
  });
  it.each([
    { density: 2, width: 1920, height: 1017 },
    { density: 1, width: 2560, height: 1377 },
    { density: 1, width: 3840, height: 2097 },
  ])(
    'uses sustained terrain headroom at native $density× on a $width px viewport',
    ({ density, width, height }) => {
      const scale = new AdaptivePixelRatio();
      scale.configure(true, density, width, height);
      let sample = run(scale, 0, 1000 / 60, 320);
      expect(sample.changes).toEqual([]);
      expect(scale.allowsExtraMapDetail).toBe(false);
      sample = run(scale, sample.time, 1000 / 60, 120);
      expect(sample.changes).toEqual([]);
      expect(scale.allowsExtraMapDetail).toBe(true);
      sample = run(scale, sample.time, 1000 / 30, 60);
      expect(sample.changes).toEqual([]);
      expect(scale.allowsExtraMapDetail).toBe(false);
      sample = run(scale, sample.time, 1000 / 60, 850);
      expect(sample.changes).toEqual([]);
      expect(scale.allowsExtraMapDetail).toBe(true);
      expect(scale.frame(sample.time + 16, false)).toBeUndefined();
      expect(scale.allowsExtraMapDetail).toBe(false);
      expect(scale.configure(false, density, width, height)).toBeUndefined();
      run(scale, sample.time + 1000, 1000 / 60, 600);
      expect(scale.allowsExtraMapDetail).toBe(false);
    },
  );
});
