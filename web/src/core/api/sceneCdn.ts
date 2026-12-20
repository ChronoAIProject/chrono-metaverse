import { sha256HexOfText } from '../hash';
import { matchesAssetHash } from './assetCache';

export const STAGING = 'https://chrono-metaverse-chronoai.apps.nyxid.ai';
const PRODUCTION = 'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai';
const CDN = 'https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/';

type Index = Record<string, unknown>;
const indexes = new WeakMap<typeof fetch, Promise<Index | null>>();
const stagingReaders = new WeakSet<typeof fetch>();

/** 桌面窗口没有 staging 网页来源。只对显式绑定 staging 的匿名读取函数启用同一份清单。 */
export function stagingReader(reader: typeof fetch): typeof fetch {
  stagingReaders.add(reader);
  return reader;
}

/** 独立构造请求，避免附带分享令牌、组合编号或浏览器会话。超时涵盖响应体读取。 */
async function download<T>(
  fetcher: typeof fetch,
  file: string,
  timeout: number,
  read: (response: Response) => Promise<T>,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetcher(CDN + file, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
    return response.status === 200 ? await read(response) : null;
  } catch {
    // 网络、超时或数据错误均由原接口兜底。
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readIndex(response: Response): Promise<Index | null> {
  const { version, files } = await response.json();
  return version === 1 && files && typeof files === 'object' && !Array.isArray(files)
    ? files
    : null;
}

export async function sceneCdnBlob(
  fetcher: typeof fetch,
  hash: string,
  read: (response: Response) => Promise<Blob>,
): Promise<Blob | null> {
  const origin = globalThis.location?.origin;
  if (origin !== STAGING && origin !== PRODUCTION && !stagingReaders.has(fetcher)) return null;
  // 同一页面的各空间共用一次索引请求。失败时也保留结果，避免每个模型都重试。
  let pending = indexes.get(fetcher);
  if (!pending) {
    pending = download(fetcher, 'index.json', 5_000, readIndex);
    indexes.set(fetcher, pending);
  }
  const files = await pending;
  if (!files) return null;
  // 索引只提供二次哈希。只对已知哈希在本地查表，不向 CDN 探测未知对象。
  const key = sha256HexOfText('cdn:' + hash);
  const ext = Object.hasOwn(files, key) && files[key];
  if (typeof ext !== 'string' || !/^(glb|png|jpe?g|webp)$/.test(ext)) return null;
  return download(fetcher, `asset.${hash}.${ext}`, 30_000, async (response) => {
    const blob = await read(response);
    return (await matchesAssetHash(blob, hash)) ? blob : null;
  });
}
