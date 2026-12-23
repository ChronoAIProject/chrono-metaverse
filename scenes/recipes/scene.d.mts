import type { EntityBody, AnchorBody, Region, Plot } from '@chrono-metaverse/sdk';

export interface CompiledScene {
  spaceId: string;
  seq: number;
  at: string;
  entities: { id: string; body: EntityBody; hash: string }[];
  anchors: AnchorBody[];
  regions: Region[];
  plots: Plot[];
}

interface RuntimeSources {
  spaceId: string;
  sources: ReadonlyMap<string, { kind?: unknown; url?: unknown; link?: unknown }>;
}
export function runtimeFromSnapshot(snapshot: {
  spaceId: string;
  entities: readonly ({ id: string; body: EntityBody } | EntityBody)[];
}): RuntimeSources;
export function compileScene(
  entry: URL | string,
  options?: { spaceId?: string; runtime?: RuntimeSources },
): CompiledScene;
