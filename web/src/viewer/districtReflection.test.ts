import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { sampleDistrictReflection } from './districtReflection';

it('averages lower-hemisphere radiance in linear light across the registered buildings', () => {
  // Two buildings with three 4x4 panorama cells each, including their longitude gutters.
  const image = new Image(12, 8);
  const context = {
    drawImage: vi.fn(),
    getImageData: () => {
      const data = new Uint8ClampedArray(6 * 4 * 4);
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 6; x++) {
          data.set(y % 2 === 0 ? [255, 128, 0, 255] : [0, 128, 255, 255], (y * 6 + x) * 4);
        }
      }
      return { data };
    },
  };
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
  canvas.mockImplementation(() => context as unknown as CanvasRenderingContext2D);
  try {
    const result = new THREE.Vector4(0, 0, 0, 0);
    sampleDistrictReflection(image, 2, 8, result);
    expect(context.drawImage.mock.calls.map((args) => args.slice(1, 5))).toEqual([
      [1, 0, 2, 2],
      [5, 0, 2, 2],
      [9, 0, 2, 2],
      [1, 4, 2, 2],
      [5, 4, 2, 2],
      [9, 4, 2, 2],
    ]);
    const nadir = Math.sin(Math.PI / 8),
      horizon = Math.sin((3 * Math.PI) / 8);
    expect(result.x).toBeCloseTo((8 * nadir) / (nadir + horizon));
    expect(result.y).toBeCloseTo(8 * new THREE.Color(0x808080).g);
    expect(result.z).toBeCloseTo((8 * horizon) / (nadir + horizon));
    expect(result.w).toBeCloseTo(1 / Math.sin(Math.PI / 4));
  } finally {
    canvas.mockRestore();
  }
});
