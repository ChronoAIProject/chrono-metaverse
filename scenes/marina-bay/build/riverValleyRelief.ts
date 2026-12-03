import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { EntityBody } from '@chrono-metaverse/sdk';

interface Grid {
  bounds: number[];
  width: number;
  height: number;
  metres: string;
}

interface Relief {
  mapEntity: string;
  grid: Grid;
  credit: { attribution: string; page: string };
}

interface RaisedModel {
  entityId: string;
  source: string;
  output: string;
  bounds: EntityBody['bounds'];
  top: number;
}

const reference = new URL('../references/river-valley-relief/', import.meta.url);
const original: Omit<Grid, 'metres'> & { sampleHash: string; attribution: string } = JSON.parse(
  readFileSync(new URL('previous-grid.json', reference), 'utf8'),
);
const models: RaisedModel[] = JSON.parse(readFileSync(new URL('models.json', reference), 'utf8'));
const configured: EntityBody = JSON.parse(readFileSync(new URL('./southern-relief.json', import.meta.url), 'utf8'));
const target = configured.props?.regionalRelief as Relief;

/** Upgrade the previous surveyed grid while preserving live edits to other entity fields. */
export function riverValleyRelief(saved?: EntityBody): { entity: EntityBody; parks: boolean } {
  if (!saved) return { entity: configured, parks: true };
  const relief = saved.props?.regionalRelief as Relief | undefined;
  if (relief?.mapEntity !== target.mapEntity) return { entity: saved, parks: false };
  const grid = relief.grid;
  if (isDeepStrictEqual(grid, target.grid)) return { entity: saved, parks: true };
  if (grid?.height !== original.height || grid.width !== original.width ||
      !isDeepStrictEqual(grid.bounds, original.bounds) || typeof grid.metres !== 'string' ||
      createHash('sha256').update(grid.metres).digest('hex') !== original.sampleHash) {
    return { entity: saved, parks: false };
  }
  const parkAttribution = target.credit.attribution.slice(original.attribution.length).trim();
  const attribution = relief.credit?.attribution
    ? [relief.credit.attribution, parkAttribution].join(' ')
    : target.credit.attribution;
  const credit = { ...target.credit, ...relief.credit, attribution };
  const regionalRelief = { ...relief, grid: target.grid, credit };
  return { entity: { ...saved, props: { ...saved.props, regionalRelief } }, parks: true };
}

/** The tree tiles are authored here. Two shadow meshes are inherited from the selected base. */
export function placeParkModels(entities: EntityBody[], base: readonly EntityBody[]): void {
  for (const patch of models) {
    const index = entities.findIndex(entity => entity.entityId === patch.entityId);
    const saved = base.find(entity => entity.entityId === patch.entityId);
    const body = saved ?? entities[index];
    if (!body) continue;
    let placed = body;
    if (body.assetHash === patch.source && isDeepStrictEqual(body.bounds, patch.bounds) && !body.transform) {
      const [x, , z] = body.bounds.max;
      placed = { ...body, assetHash: patch.output, bounds: { ...body.bounds, max: [x, patch.top, z] } };
    }
    if (index >= 0) entities[index] = placed;
    else if (placed !== body) entities.push(placed);
  }
}
