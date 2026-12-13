import { invoke } from '@tauri-apps/api/core';
import { STAGING, stagingReader } from '../core/api/sceneCdn';

function unpack(frame: ArrayBuffer): Response {
  const view = new DataView(frame);
  const status = view.getUint16(0);
  const start = 3 + view.getUint8(2);
  const type = new TextDecoder().decode(new Uint8Array(frame, 3, start - 3));
  const body = [204, 205, 304].includes(status) ? null : new Uint8Array(frame, start);
  return new Response(body, {
    status,
    headers: { 'Content-Type': type, 'Content-Length': String(frame.byteLength - start) },
  });
}

export function createStagingFetch(signal?: AbortSignal): typeof fetch {
  return stagingReader(async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), STAGING);
    const headers = new Headers(init?.headers ?? request?.headers);
    if (
      (init?.method ?? request?.method ?? 'GET') !== 'GET' ||
      headers.has('Authorization') ||
      headers.has('Cookie') ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw new TypeError('在线空间只支持匿名读取。');
    }
    // 只跨进程传递地址。主机、路径和查询字段由原生端独立校验。
    const signals = [signal, init?.signal ?? request?.signal].filter((s): s is AbortSignal => !!s);
    for (const s of signals) s.throwIfAborted();
    let cancel: () => void;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(new DOMException('已取消下载。', 'AbortError'));
      for (const s of signals) s.addEventListener('abort', cancel, { once: true });
    });
    try {
      return unpack(
        await Promise.race([invoke<ArrayBuffer>('staging_get', { url: url.href }), aborted]),
      );
    } finally {
      for (const s of signals) s.removeEventListener('abort', cancel!);
    }
  });
}

export const stagingFetch = createStagingFetch();
