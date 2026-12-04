import * as THREE from 'three';
import { expect, it } from 'vitest';
import { CloudDrift, cloudField } from './cloudDrift';

it('advances from frame deltas and resumes without consuming paused time', () => {
  const scene = new THREE.Scene();
  const drift = new CloudDrift(
    scene,
    { azimuth: 30, elevation: 40, directFraction: 0.7, skyColor: [1, 1, 1], sunColor: [1, 1, 1] },
    0,
    0.001,
  );
  drift.update(true, 500);
  expect(cloudField(scene).x).toBe(0);
  drift.update(true, 550);
  const x = cloudField(scene).x;
  expect(x).toBeCloseTo(0.00005, 8);
  drift.update(true);
  drift.update(true, 60000);
  expect(cloudField(scene).x).toBe(x);
  drift.update(false, 60050);
  drift.update(true, 64000);
  expect(cloudField(scene).x).toBe(x);
  drift.dispose();
  expect(cloudField(scene).lengthSq()).toBe(0);
  expect(scene.children).toHaveLength(0);
});
