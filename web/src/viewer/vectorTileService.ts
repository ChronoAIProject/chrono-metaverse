import type { GeographicReference } from '../core/externalSource';
import type { GeoReference, Tile } from './geography';
import { vectorGeometry } from './vectorGeometry';
import {
  unpackTile,
  type PackedTile,
  type TileJob,
  type TileReply,
  type VectorOptions,
} from './vectorGeometryTransfer';

interface PendingTile {
  job: TileJob;
  resolve: (tile?: PackedTile) => void;
  reject: (reason: unknown) => void;
}

export class VectorTileService {
  private worker?: Worker;
  private disabled = false;
  private active?: number;
  private sequence = 0;
  private readonly pending = new Map<number, PendingTile>();

  constructor(
    private readonly config: GeographicReference,
    private readonly reference: GeoReference,
  ) {}

  private disableWorker() {
    this.disabled = true;
    this.worker?.terminate();
    this.worker = undefined;
    this.active = undefined;
    for (const p of this.pending.values()) p.resolve();
    this.pending.clear();
  }

  private startWorker() {
    if (this.worker || this.disabled) return;
    try {
      const worker = new Worker(new URL('./vectorTileWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = ({ data }: MessageEvent<TileReply>) => {
        this.active = undefined;
        const p = this.pending.get(data.id);
        if (p) {
          this.pending.delete(data.id);
          if ('error' in data) p.reject(new Error(data.error));
          else p.resolve(data.tile);
        }
        this.dispatch();
      };
      worker.onerror = worker.onmessageerror = () => this.disableWorker();
      this.worker = worker;
    } catch {
      this.disableWorker();
    }
  }

  private dispatch() {
    if (!this.worker || this.active !== undefined) return;
    const next = this.pending.values().next().value;
    if (!next) return;
    this.active = next.job.id;
    try {
      // Keep the compressed input available if this browser cannot run the module worker.
      this.worker.postMessage(next.job);
    } catch {
      this.disableWorker();
    }
  }

  async build(signal: AbortSignal, bytes: Uint8Array, tile: Tile, ...options: VectorOptions) {
    signal.throwIfAborted();
    this.startWorker();
    if (this.worker) {
      const id = this.sequence++;
      const cancel = () => {
        this.pending.get(id)?.reject(signal.reason);
        this.pending.delete(id);
      };
      try {
        const packed = await new Promise<PackedTile | undefined>((resolve, reject) => {
          this.pending.set(id, {
            job: { id, bytes, tile, reference: this.config, options },
            resolve,
            reject,
          });
          signal.addEventListener('abort', cancel, { once: true });
          // Queue locally so turning away can discard a tile before the worker starts it.
          this.dispatch();
        });
        signal.throwIfAborted();
        if (packed) return unpackTile(packed);
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }
    return vectorGeometry(bytes, tile, this.reference, ...options);
  }

  dispose() {
    this.disableWorker();
  }
}
