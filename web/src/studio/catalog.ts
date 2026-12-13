// 只列出本次公开的 staging 空间。导入时重新向服务端读取当前可见版本。
export const catalog: Array<{ id: string; name: string }> = [
  { id: 'chronoai-lobby', name: 'ChronoAI 前厅' },
  { id: 'chronoai-office', name: 'ChronoAI 办公室' },
  { id: 'flower-town', name: '街角花店' },
  { id: 'marina-bay', name: 'Marina Bay' },
  { id: 'marina-bay-office', name: 'Marina Bay + ChronoAI 办公室' },
  { id: 'street-corner', name: '街角：前厅与花店' },
];
