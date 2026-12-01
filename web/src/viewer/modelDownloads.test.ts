import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { ModelDownloads } from './modelDownloads';

function box(x: number, z: number) {
  return new Box3(new Vector3(x - 1, -1, z - 1), new Vector3(x + 1, 1, z + 1));
}

it('orders queued shared models by the largest visible instance at dispatch', async () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 150);
  const queue = new ModelDownloads(camera);
  queue.autoUpdate = false;
  const seen: string[] = [];
  const jobs = ['unbounded', 'offscreen', 'distant', 'shared', 'near'].map((key) =>
    queue.add(key, () => seen.push(key)),
  );
  queue.include('offscreen', box(0, 10));
  queue.include('distant', box(0, -70));
  queue.include('shared', box(0, -12));
  queue.include('shared', box(0, 20));
  queue.include('near', box(0, -0.5));
  queue.tryRunJobs();
  await Promise.all(jobs);
  expect(seen).toEqual(['near', 'shared', 'distant', 'unbounded', 'offscreen']);
});
