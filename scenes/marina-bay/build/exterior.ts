import { readFileSync } from 'node:fs';
import type { EntityBody } from '@chrono-metaverse/sdk';
import type exterior from './exterior.v1.json';

export function exteriorRules() {
  const rules: typeof exterior = JSON.parse(
    readFileSync(new URL('./exterior.v1.json', import.meta.url), 'utf8'),
  );
  if (
    rules?.version !== 1 ||
    typeof rules.regionId !== 'string' || !rules.regionId ||
    !Array.isArray(rules.prefixes) || !rules.prefixes.length ||
    rules.prefixes.some(prefix => typeof prefix !== 'string' || !prefix) ||
    !Array.isArray(rules.protectedIds) || rules.protectedIds.some(id => typeof id !== 'string' || !id)
  ) throw new Error('未知外景版本或范围无效');
  const ownsId = (id: string) =>
    !rules.protectedIds.includes(id) && rules.prefixes.some(prefix => id.startsWith(prefix));
  const includes = (entity: EntityBody) =>
    entity.layer === 'ext' && entity.regionId === rules.regionId && ownsId(entity.entityId);
  return { ...rules, ownsId, includes };
}
