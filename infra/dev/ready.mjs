// 只读本次启动新增的日志。先订阅再消费已有字节，兼容进程先就绪的情况。
import { openSync, readSync, watch } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const [, , service, path, seconds] = process.argv;
const markers = { 'mock-nyxid': '已启动', api: '索引已就绪', web: 'Local:' };
const timer = setTimeout(() => process.exit(1), Number(seconds) * 1000);
const file = openSync(path, 'r');
const decoder = new StringDecoder();
const bytes = Buffer.alloc(8192);
const listener = watch(path, consume);
let previous = '';
function consume() {
  for (let n; (n = readSync(file, bytes, 0, bytes.length, null)) > 0;) {
    const text = previous + decoder.write(bytes.subarray(0, n));
    const ready = service === 'lobby'
      ? /任务完成|AlreadyDone/.test(text)
      : text.includes(markers[service]);
    if (ready) {
      clearTimeout(timer);
      listener.close();
      return;
    }
    if (/接口服务退出|error when starting dev server|EADDRINUSE|任务最终失败|部署配置种子失败/.test(text)) process.exit(1);
    previous = text.slice(-80);
  }
}
consume();
