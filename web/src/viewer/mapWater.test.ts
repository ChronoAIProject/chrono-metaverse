import { Color, Texture, TextureLoader, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { mapWaterMaterial } from './mapWater';

it('两张相位图各自载入后才启用波形演化，释放材质后忽略迟到的回调', () => {
  const pending = new Map<Texture, () => void>();
  const load = vi.spyOn(TextureLoader.prototype, 'load').mockImplementation((_url, loaded) => {
    const texture = new Texture(document.createElement('img'));
    pending.set(texture, () => loaded?.(texture));
    return texture;
  });
  try {
    const plain = mapWaterMaterial(false);
    expect(load).not.toHaveBeenCalled();
    plain.dispose();
    for (const disposeEarly of [false, true]) {
      const material = mapWaterMaterial(false, undefined, {
        center: new Vector3(),
        reflectance: new Color(),
        rmsRippleSlope: 0.03,
      });
      const { uniforms } = material;
      const finish = (name: string) => pending.get(uniforms[name]!.value)!();
      finish('ripplePhase');
      finish('rippleField');
      finish('gravityField');
      expect(uniforms.spectrumReady!.value).toBe(true);
      expect(uniforms.phaseReady!.value).toBe(false);
      const release = vi.fn();
      for (const name of [
        'gravityField',
        'rippleField',
        'gravityPhase',
        'ripplePhase',
        'slopeReflectance',
      ]) {
        uniforms[name]!.value.addEventListener('dispose', release);
      }
      if (disposeEarly) material.dispose();
      finish('gravityPhase');
      expect(uniforms.phaseReady!.value).toBe(!disposeEarly);
      if (!disposeEarly) material.dispose();
      expect(release).toHaveBeenCalledTimes(5);
    }
  } finally {
    load.mockRestore();
  }
});
