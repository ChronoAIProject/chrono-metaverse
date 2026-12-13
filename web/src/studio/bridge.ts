import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type Quality = 'draft' | 'hd' | 'uhd';
export type Camera = {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
};
export type Engine = { version: string };
export type Output = { id: string; quality: Quality; created: number };
export type Project = { id: string; name: string; bytes: number; outputs: Output[] };

const BLOCK = 8 * 1024 * 1024;

async function saveOnline(id: string, name: string, seq: number, glb: ArrayBuffer) {
  const bytes = glb.byteLength;
  if (bytes <= BLOCK) {
    return invoke<Project>('save_online', glb, {
      headers: {
        'x-space-id': id,
        'x-space-name': encodeURIComponent(name),
        'x-space-seq': String(seq),
      },
    });
  }
  const token = await invoke<string>('online_start', { id, name, seq, bytes });
  try {
    for (let offset = 0; offset < bytes; offset += BLOCK) {
      await invoke('online_part', glb.slice(offset, offset + BLOCK), {
        headers: { 'x-transfer': token, 'x-offset': String(offset) },
      });
    }
    return await invoke<Project>('online_finish', { token });
  } catch (error) {
    await invoke('abort_transfer', { token }).catch(() => {});
    throw error;
  }
}

async function model(id: string, bytes = 0): Promise<ArrayBuffer> {
  if (bytes <= BLOCK) return invoke<ArrayBuffer>('model', { id });
  const token = await invoke<string>('model_start', { id, bytes });
  try {
    const view = new Uint8Array(bytes);
    for (let offset = 0; offset < bytes; offset += BLOCK) {
      const part = await invoke<ArrayBuffer>('model_part', { token, offset });
      if (part.byteLength !== Math.min(BLOCK, bytes - offset)) throw Error('模型读取不完整。');
      view.set(new Uint8Array(part), offset);
    }
    return view.buffer;
  } catch (error) {
    await invoke('abort_transfer', { token }).catch(() => {});
    throw error;
  }
}

// 文件路径、安装来源和运行参数只由本机宿主决定。
export const studio = {
  projects: () => invoke<Project[]>('projects'),
  importModel: () => invoke<Project | null>('import_model'),
  saveOnline,
  model,
  detect: () => invoke<Engine | null>('detect'),
  install: () => invoke<Engine>('install'),
  render: (id: string, camera: Camera, quality: Quality) =>
    invoke<Output>('render', { id, camera, quality }),
  reveal: (id: string, outputId: string | null) => invoke<void>('reveal', { id, outputId }),
  openBlend: (id: string, outputId: string) => invoke<void>('open_blend', { id, outputId }),
  image: (id: string, outputId: string) => invoke<ArrayBuffer>('image', { id, outputId }),
  onProgress: (callback: (message: string) => void) =>
    listen<string>('progress', ({ payload }) => callback(payload)),
};
