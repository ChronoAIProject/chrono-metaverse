import type { ConfigEnv } from 'vite';

export function devDemoPath({ command, mode, isPreview }: ConfigEnv, env: NodeJS.ProcessEnv) {
  if (
    command !== 'serve' ||
    isPreview ||
    mode === 'fixtures' ||
    mode === 'test' ||
    env.VITEST ||
    env.NODE_ENV === 'test'
  )
    return null;

  // 与 metaverse-core 的 is_space_id 一致。拒绝完整链接、查询串和令牌。
  const id = env.METAVERSE_DEV_DEMO_SPACE;
  return id && /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(id) ? `/s/${id}` : null;
}
