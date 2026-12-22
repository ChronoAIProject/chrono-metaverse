"""一次阻塞等待本地服务退出，不向重用进程号的其他进程发送信号。"""

import os
import select
import sys
from contextlib import closing


def wait_exit(pid: int, timeout: int) -> bool:
    if hasattr(select, "kqueue"):
        with closing(select.kqueue()) as queue:
            event = select.kevent(
                pid,
                filter=select.KQ_FILTER_PROC,
                flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                fflags=select.KQ_NOTE_EXIT,
            )
            return bool(queue.control([event], 1, timeout))
    if hasattr(os, "pidfd_open"):
        fd = os.pidfd_open(pid)
        try:
            return bool(select.select([fd], [], [], timeout)[0])
        finally:
            os.close(fd)
    raise SystemExit("需要支持 kqueue 或 pidfd 的系统")


if __name__ == "__main__":
    try:
        sys.exit(0 if wait_exit(int(sys.argv[1]), int(sys.argv[2])) else 1)
    except ProcessLookupError:
        pass  # 在订阅前已经退出。
