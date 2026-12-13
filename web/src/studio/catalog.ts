import spaces from '../../build/studio-spaces.json';

// 导入时重新向服务端读取当前可见版本。
export const catalog: Array<{ id: string; name: string }> = spaces;
