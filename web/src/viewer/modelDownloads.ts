import { PriorityQueue } from '3d-tiles-renderer/core';
import { Box3, type PerspectiveCamera } from 'three';

/** Estimate visible area in normalized device coordinates, including bounds crossing the eye. */
function visibleArea(box: Box3, camera: PerspectiveCamera, projected: Box3): number {
  projected.copy(box).applyMatrix4(camera.matrixWorldInverse);
  projected.min.z = Math.max(projected.min.z, -camera.far);
  projected.max.z = Math.min(projected.max.z, -camera.near);
  if (projected.isEmpty()) return 0;
  projected.applyMatrix4(camera.projectionMatrix);
  const width = Math.min(1, projected.max.x) - Math.max(-1, projected.min.x);
  const height = Math.min(1, projected.max.y) - Math.max(-1, projected.min.y);
  return Math.max(0, width) * Math.max(0, height);
}

export class ModelDownloads extends PriorityQueue {
  private readonly bounds = new Map<string, Box3[]>();
  private readonly areas = new Map<string, number>();
  private readonly projected = new Box3();

  constructor(private readonly camera: PerspectiveCamera) {
    super();
    this.maxJobs = 8;
    this.priorityCallback = (a: string, b: string) =>
      (this.areas.get(a) ?? 0) - (this.areas.get(b) ?? 0);
  }

  include(hash: string, box: Box3) {
    const existing = this.bounds.get(hash);
    if (existing) existing.push(box);
    else this.bounds.set(hash, [box]);
  }

  clearBounds() {
    this.bounds.clear();
    this.areas.clear();
  }

  override sort() {
    this.camera.updateWorldMatrix(true, false);
    this.areas.clear();
    for (const [hash, boxes] of this.bounds) {
      if (!this.has(hash)) {
        this.bounds.delete(hash);
        continue;
      }
      // A shared model can appear in multiple members, including one behind the camera.
      let largest = 0;
      for (const box of boxes) {
        largest = Math.max(largest, visibleArea(box, this.camera, this.projected));
      }
      this.areas.set(hash, largest);
    }
    super.sort();
  }
}
