import { Box3, Mesh, Object3D, PerspectiveCamera, Vector2, Vector3 } from 'three';
import type { EntityBody } from '../core/api/types';
import { record } from '../core/externalSource';

interface Zone {
  outline: Vector2[];
  bounds: Box3;
}

function zone(value: unknown): Zone | null {
  const z = record(value);
  if (
    !z ||
    typeof z.floor !== 'number' ||
    typeof z.ceiling !== 'number' ||
    !Number.isFinite(z.floor) ||
    !Number.isFinite(z.ceiling) ||
    z.floor >= z.ceiling ||
    !Array.isArray(z.outline) ||
    z.outline.length < 3
  )
    return null;
  const outline: Vector2[] = [];
  const bounds = new Box3();
  for (const point of z.outline) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return null;
    outline.push(new Vector2(point[0], point[1]));
    bounds.expandByPoint(new Vector3(point[0], z.floor, point[1]));
    bounds.expandByPoint(new Vector3(point[0], z.ceiling, point[1]));
  }
  return { outline, bounds };
}

// A camera that straddles a wall or slab still gets the cutaway. Test clearance to
// the actual perimeter, including the concave corners of the footprint.
function contains({ outline, bounds }: Zone, eye: Vector3, radius: number) {
  if (
    !bounds.containsPoint(eye) ||
    eye.y - radius <= bounds.min.y ||
    eye.y + radius >= bounds.max.y
  )
    return false;
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j]!,
      b = outline[i]!;
    const dx = b.x - a.x,
      dz = b.y - a.y;
    const length2 = dx * dx + dz * dz;
    if (length2 === 0) continue;
    const x = eye.x - a.x,
      z = eye.z - a.y;
    const t = Math.max(0, Math.min(1, (x * dx + z * dz) / length2));
    if ((x - t * dx) ** 2 + (z - t * dz) ** 2 <= radius * radius) return false;
    if (a.y > eye.z !== b.y > eye.z && x < (z * dx) / dz) inside = !inside;
  }
  return inside;
}

/** One room in member-local metres. Its eye, fixtures and cutaway follow the member placement. */
export class RoomCeiling {
  private readonly eye = new Vector3();
  private readonly objects: Object3D[] = [];
  private readonly targets = new Map<string, Set<string> | null>();
  private visible = false;

  private constructor(
    private readonly member: Object3D,
    private readonly zones: Zone[],
  ) {}

  static from(entity: EntityBody, member: Object3D): RoomCeiling | null {
    const config = record(entity.props?.ceilingInterior);
    if (!config || !Array.isArray(config.zones)) return null;
    const zones = config.zones.map(zone);
    if (!zones.length || !zones.every((z): z is Zone => z !== null)) return null;
    const result = new RoomCeiling(member, zones);
    result.targets.set(entity.entityId, null);
    for (const item of Array.isArray(config.attachments) ? config.attachments : []) {
      const part = record(item);
      if (typeof part?.entityId !== 'string') continue;
      if (part.materials === undefined) result.targets.set(part.entityId, null);
      else if (
        Array.isArray(part.materials) &&
        part.materials.every((m) => typeof m === 'string')
      ) {
        result.targets.set(part.entityId, new Set(part.materials));
      }
    }
    return result;
  }

  includes(id: string) {
    return this.targets.has(id);
  }

  attach(id: string, object: Object3D) {
    const materials = this.targets.get(id);
    if (materials === undefined) return;
    const add = (part: Object3D) => {
      part.visible = this.visible;
      this.objects.push(part);
    };
    if (materials === null) add(object);
    else
      object.traverse((part) => {
        if (part instanceof Mesh && [part.material].flat().every((m) => materials.has(m?.name)))
          add(part);
      });
  }

  private containsCamera(camera: PerspectiveCamera): boolean {
    this.member.worldToLocal(this.eye.copy(camera.position));
    const projection = camera.projectionMatrix.elements;
    const radius = camera.near * Math.hypot(1, 1 / projection[0]!, 1 / projection[5]!);
    return this.zones.some((z) => contains(z, this.eye, radius));
  }

  update(camera: PerspectiveCamera, enabled: boolean) {
    const visible = enabled && this.containsCamera(camera);
    if (visible === this.visible) return;
    this.visible = visible;
    for (const object of this.objects) object.visible = visible;
  }
}
