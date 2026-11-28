import { afterEach, expect, it, vi } from 'vitest';
import type { GeographicReference, VectorContent } from '../core/externalSource';
import { vectorTileFixture } from '../test/vectorTile';
import { GeoReference, tileCoordinates } from './geography';
import { vectorGeometry } from './vectorGeometry';
import { packTile, type TileJob, type TileReply } from './vectorGeometryTransfer';
import { VectorTileService } from './vectorTileService';

const tile = { z: 14, x: 14517, y: 6460 };
const [longitude, latitude] = tileCoordinates(tile.x + 0.5, tile.y + 0.5, tile.z);
const config: GeographicReference = { longitude, latitude, origin: [4, -60, 8], heading: 37 };
const reference = new GeoReference(config);
const style: VectorContent['extrusion'] = {
  layer: 'shapes',
  heightProperty: 'elevation',
  defaultHeight: 8,
  maxHeight: 1000,
  maxDistance: 20000,
  color: '#aabbcc',
};

class TileWorker {
  static latest: TileWorker;
  jobs: TileJob[] = [];
  onmessage!: (event: { data: TileReply }) => void;
  onerror!: () => void;
  terminate = vi.fn();
  constructor() {
    TileWorker.latest = this;
  }
  postMessage(job: TileJob) {
    this.jobs.push(job);
  }
  complete(index: number) {
    const job = this.jobs[index]!;
    const result = vectorGeometry(
      job.bytes,
      job.tile,
      new GeoReference(job.reference),
      ...job.options,
    );
    const buffers = new Set<ArrayBuffer>();
    const tile = packTile(result, buffers);
    this.onmessage({ data: structuredClone({ id: job.id, tile }, { transfer: [...buffers] }) });
  }
}

afterEach(() => vi.unstubAllGlobals());

it('discards cancelled tiles before dispatch and ignores a stale worker reply', async () => {
  vi.stubGlobal('Worker', TileWorker);
  const service = new VectorTileService(config, reference),
    first = new AbortController(),
    second = new AbortController();
  const bytes = vectorTileFixture(24);
  const stale = service.build(first.signal, bytes, tile, style);
  const queued = service.build(second.signal, bytes, tile, style);
  const current = service.build(new AbortController().signal, bytes, tile, style);
  const worker = TileWorker.latest;
  first.abort();
  second.abort();
  await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
  await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  expect(worker.jobs).toHaveLength(1);
  worker.complete(0);
  expect(worker.jobs.map((j) => j.id)).toEqual([0, 2]);
  worker.complete(1);
  const result = await current,
    expected = vectorGeometry(bytes, tile, reference, style);
  expect(result.features).toBe(expected.features);
  expect(result.geometry.getAttribute('normal').normalized).toBe(true);
  expect(Array.from(result.geometry.getAttribute('position').array)).toEqual(
    Array.from(expected.geometry.getAttribute('position').array),
  );
  expect(Array.from(result.geometry.index!.array)).toEqual(
    Array.from(expected.geometry.index!.array),
  );
  expect(result.geometry.boundingSphere).toEqual(expected.geometry.boundingSphere);
  expect(result.geometry.boundingBox).toEqual(expected.geometry.boundingBox);
  service.dispose();
});

it('retains compressed input and resumes outstanding loads when the worker fails', async () => {
  vi.stubGlobal('Worker', TileWorker);
  const service = new VectorTileService(config, reference),
    bytes = vectorTileFixture(24);
  const build = () => service.build(new AbortController().signal, bytes, tile, style);
  const a = build(),
    b = build();
  const worker = TileWorker.latest;
  worker.onerror();
  expect((await a).features).toBeGreaterThan(0);
  expect((await b).features).toBe((await build()).features);
  expect(worker.jobs).toHaveLength(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  service.dispose();
});
