import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { IDENTITY_PLACEMENT, placePoint } from '../core/scene';
import { CameraArea } from './cameraArea';

const area = { center: [12, -4] as [number, number], floor: -3, radius: 20, height: 16 };

describe('authored camera area', () => {
  it('lights the ground seen beneath a high boundary-clipped pivot without moving the camera', () => {
    const volume = new CameraArea(
      { center: [0, 0], radius: 850, floor: -60, height: 360 },
      IDENTITY_PLACEMENT,
    );
    const eye = new Vector3(0, 280, 800);
    const pivot = new Vector3(0, -620, 9800);
    volume.fitDestination(eye, pivot);
    const original = pivot.clone();
    const slope = Math.tan((Math.PI * 25) / 180);
    const sunFocus = volume.overlookShadowFocus(eye, pivot, -60, slope);
    expect(sunFocus.y).toBeCloseTo(-60);
    expect(sunFocus.z).toBeCloseTo(eye.z + 340 / Math.tan(Math.atan(0.1) + Math.atan(0.5 * slope)));
    expect(pivot).toEqual(original);
    expect(eye.toArray()).toEqual([0, 280, 800]);

    for (const [position, look] of [
      [eye, new Vector3(0, 270, 810)],
      [new Vector3(0, -57, 800), new Vector3(0, -57, 849.95)],
      [eye, new Vector3(0, -60, 849.95)],
      [new Vector3(0, 120, 840), new Vector3(0, 235, 849.95)],
    ] as const) {
      expect(volume.overlookShadowFocus(position, look, -60, slope)).toBe(look);
    }
  });

  it('keeps an in-bounds pose exact and contains a distant orbit and its pivot', () => {
    const volume = new CameraArea(area, IDENTITY_PLACEMENT);
    const eye = new Vector3(11, 8, 3);
    const pivot = new Vector3(6, 0, -3);
    expect(volume.constrain(eye, pivot)).toBe(false);
    expect(eye.toArray()).toEqual([11, 8, 3]);
    eye.set(1000, 400, -1000);
    pivot.set(800, 250, -800);
    expect(volume.constrain(eye, pivot)).toBe(true);
    for (const p of [eye, pivot]) {
      expect(Math.hypot(p.x - 12, p.z + 4)).toBeLessThanOrEqual(20.000001);
      expect(p.y).toBeLessThanOrEqual(13);
    }
    expect(eye.distanceTo(pivot)).toBeGreaterThan(0);
  });

  it('shortens a distant look ray without moving an in-bounds saved viewpoint', () => {
    const volume = new CameraArea(area, IDENTITY_PLACEMENT);
    const eye = new Vector3(14, 2, 0);
    const target = new Vector3(110, 34, 160);
    const direction = target.clone().sub(eye).normalize();
    volume.fitDestination(eye, target);
    expect(eye.toArray()).toEqual([14, 2, 0]);
    expect(target.clone().sub(eye).normalize().distanceTo(direction)).toBeLessThan(1e-10);
    expect(Math.hypot(target.x - 12, target.z + 4)).toBeCloseTo(19.95);
  });

  it('contains the walking eye in a rotated member while preserving the look direction', () => {
    const placement = { offset: [20, 4, -8] as [number, number, number], rotation: 90 };
    const volume = new CameraArea(area, placement);
    const center = new Vector3(...placePoint(placement, [12, -3, -4]));
    const eye = center.clone().add(new Vector3(80, -50, 0));
    const look = eye.clone().add(new Vector3(1, 2, 3));
    volume.constrain(look, eye, true);
    expect(eye.distanceTo(center)).toBeCloseTo(20);
    expect(eye.y).toBe(center.y);
    expect(look.sub(eye).distanceTo(new Vector3(1, 2, 3))).toBeLessThan(1e-10);
  });
});
