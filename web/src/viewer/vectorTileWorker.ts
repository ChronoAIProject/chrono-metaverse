import { GeoReference } from './geography';
import { vectorGeometry } from './vectorGeometry';
import { packTile, type TileJob, type TileReply } from './vectorGeometryTransfer';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<TileJob>) => void;
  postMessage: (result: TileReply, buffers: Transferable[]) => void;
};
scope.onmessage = ({ data: job }) => {
  try {
    const result = vectorGeometry(
      job.bytes,
      job.tile,
      new GeoReference(job.reference),
      ...job.options,
    );
    const buffers = new Set<ArrayBuffer>();
    const tile = packTile(result, buffers);
    scope.postMessage({ id: job.id, tile }, [...buffers]);
  } catch (error) {
    scope.postMessage(
      { id: job.id, error: error instanceof Error ? error.message : String(error) },
      [],
    );
  }
};
