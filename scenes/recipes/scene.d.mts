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

export function compileScene(entry: URL | string, options?: { spaceId?: string }): CompiledScene;
