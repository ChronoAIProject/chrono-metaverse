import { MathUtils, Vector3 } from 'three';
import type { Environment } from '../core/environment';
import { placePoint, type Placement } from '../core/scene';

/** The cylinder follows the environment's member when it is placed in a composition. */
export class CameraArea {
  private readonly center: Vector3;
  private readonly offset = new Vector3();
  private readonly minY: number;
  private readonly maxY: number;
  private readonly radius: number;
  private readonly pivotMargin: number;

  constructor(area: NonNullable<Environment['cameraArea']>, placement: Placement) {
    this.center = new Vector3(
      ...placePoint(placement, [area.center[0], area.floor, area.center[1]]),
    );
    this.minY = this.center.y;
    this.maxY = this.minY + area.height;
    this.radius = area.radius;
    this.pivotMargin = Math.min(0.05, area.radius / 4, area.height / 4);
  }

  private project(point: Vector3, margin = 0): void {
    const dx = point.x - this.center.x;
    const dz = point.z - this.center.z;
    const distance = Math.hypot(dx, dz);
    const radius = this.radius - margin;
    if (distance > radius) {
      point.x = this.center.x + (dx * radius) / distance;
      point.z = this.center.z + (dz * radius) / distance;
    }
    point.y = MathUtils.clamp(point.y, this.minY + margin, this.maxY - margin);
  }

  /** Keep a saved eye and its bearing when only its distant look point lies outside. */
  fitDestination(eye: Vector3, target: Vector3): void {
    const point = this.offset.copy(eye);
    this.project(point, this.pivotMargin);
    if (!point.equals(eye)) {
      this.constrain(eye, target);
      return;
    }
    point.copy(target);
    this.project(point, this.pivotMargin);
    if (point.equals(target)) return;
    let inside = 0;
    let outside = 1;
    const projected = new Vector3();
    for (let i = 0; i < 40; i++) {
      const t = (inside + outside) / 2;
      point.lerpVectors(eye, target, t);
      this.project(projected.copy(point), this.pivotMargin);
      if (projected.equals(point)) inside = t;
      else outside = t;
    }
    target.lerpVectors(eye, target, inside);
  }

  /** A constrained orbit pivot can sit in open air while the lower frame shows a whole district. */
  overlookShadowFocus(
    eye: Vector3,
    pivot: Vector3,
    groundY: number | undefined,
    verticalSlope: number,
  ): Vector3 {
    if (groundY === undefined || eye.y <= groundY || verticalSlope <= 0) return pivot;
    const altitude = eye.y - groundY;
    const limit = this.radius - this.pivotMargin;
    const radial = Math.hypot(pivot.x - this.center.x, pivot.z - this.center.z);
    const atEdge = MathUtils.smoothstep(radial, limit * 0.98, limit - 1e-6);
    const weight =
      atEdge *
      MathUtils.smoothstep(altitude, 100, 180) *
      MathUtils.smoothstep((pivot.y - groundY) / altitude, 0.32, 0.5);
    if (weight === 0) return pivot;

    const dx = pivot.x - eye.x,
      dz = pivot.z - eye.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal === 0) return pivot;
    // Halfway from the centre to the bottom of the frame stays on nearby receivers
    // even when the centre ray points at the horizon several kilometres away.
    const dip = Math.atan2(eye.y - pivot.y, horizontal) + Math.atan(0.5 * verticalSlope);
    if (dip <= 0 || dip >= Math.PI / 2) return pivot;
    const reach = altitude / Math.tan(dip);
    const blend = weight * (1 - MathUtils.smoothstep(reach, 2500, 3200));
    if (blend === 0) return pivot;
    this.offset.set(eye.x + (dx / horizontal) * reach, groundY, eye.z + (dz / horizontal) * reach);
    return this.offset.lerp(pivot, 1 - blend);
  }

  /** In first person the controls' target is the eye and their object only stores the look direction. */
  constrain(position: Vector3, target: Vector3, firstPerson = false): boolean {
    this.offset.copy(target);
    this.project(target, firstPerson ? 0 : this.pivotMargin);
    this.offset.subVectors(target, this.offset);
    const moved = this.offset.lengthSq() > 0;
    position.add(this.offset);
    if (firstPerson) return moved;
    this.offset.copy(position);
    this.project(position);
    return moved || !position.equals(this.offset);
  }
}
