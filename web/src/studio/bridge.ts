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

// 文件路径、安装来源和运行参数只由本机宿主决定。
export const studio = {
  projects: () => invoke<Project[]>('projects'),
  importModel: () => invoke<Project | null>('import_model'),
  model: (id: string) => invoke<ArrayBuffer>('model', { id }),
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
