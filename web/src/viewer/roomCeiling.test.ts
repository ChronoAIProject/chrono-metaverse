import { Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import type { EntityBody } from '../core/api/types';
import { RoomCeiling } from './roomCeiling';

it('shows an occupied room only after the camera clears its doorway, walls and ceiling', () => {
  const group = new Group();
  group.position.set(12, 1, -5);
  group.rotation.y = Math.PI / 2;
  const entity = {
    entityId: 'roof',
    props: {
      ceilingInterior: {
        zones: [
          {
            outline: [
              [0, 0],
              [4, 0],
              [4, 2],
              [2, 2],
              [2, 4],
              [0, 4],
            ],
            floor: 0,
            ceiling: 3,
          },
        ],
        attachments: [{ entityId: 'passage', materials: ['Plaster'] }],
      },
    },
  } as unknown as EntityBody;
  const room = RoomCeiling.from(entity, group)!;
  const roof = new Group();
  room.attach('roof', roof);
  expect(roof.visible).toBe(false);
  const eye = new PerspectiveCamera(50, 1.5, 0.05, 1000);
  const move = (x: number, y: number, z: number) => {
    eye.position.copy(group.localToWorld(new Vector3(x, y, z)));
    room.update(eye, true);
    return roof.visible;
  };
  expect(move(1, 1.6, -1)).toBe(false);
  expect(move(1, 1.6, 0.01)).toBe(false);
  expect(move(1, 1.6, 0.25)).toBe(true);
  const plaster = new Mesh(undefined, new MeshBasicMaterial({ name: 'Plaster' })),
    floor = new Mesh();
  room.attach('passage', new Group().add(plaster, floor));
  expect(plaster.visible).toBe(true);
  expect(move(3, 1.6, 3)).toBe(false);
  expect(plaster.visible).toBe(false);
  expect(floor.visible).toBe(true);
  expect(move(1, 3.2, 1)).toBe(false);
  expect(move(1, 2.99, 1)).toBe(false);
  expect(move(1, -0.1, 1)).toBe(false);
  expect(move(1, 2.7, 1)).toBe(true);
  expect(plaster.visible).toBe(true);
  room.update(eye, false);
  expect(roof.visible).toBe(false);
  expect(plaster.visible).toBe(false);
  expect(floor.visible).toBe(true);
  room.update(eye, true);
  expect(roof.visible).toBe(true);
});
