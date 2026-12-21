import type { BuildBase, Kit } from '@chrono-metaverse/sdk';
import { editScene } from './edit.ts';

export default function build(base: BuildBase, kit: Kit) {
  if (base.target.scope !== 'physical') throw new Error('花篮位使用实体区草稿');
  return editScene(base, kit, 'office');
}
