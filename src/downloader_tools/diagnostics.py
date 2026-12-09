import re
import sys
import threading
import time
from datetime import datetime
from functools import cache
from pathlib import Path

import portalocker
import psutil


def redact(line: str) -> str:
    line = re.sub(r"https?://[^\s\"<>]+", "[URL非表示]", line)
    line = re.sub(
        r"(?i)(cookie|authorization|token|password|secret)[\"']?\s*[=: ].*", r"\1=[非表示]", line
    )
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", line)[:2048]


LOG_FILE_LIMIT = 5 * 1024**2
LOG_TOTAL_LIMIT = 100 * 1024**2
# ログ1行ごとに全ログの容量を数え直さないよう、合計値を短時間だけ再利用する。
# 上限が近い場合と期限切れの場合は実測し、他プロセスの書き込み分のずれを抑える。
_TOTAL_TTL = 5.0
_TOTAL_MARGIN = 4 * 1024**2
_totals: dict[Path, tuple[float, int]] = {}
_totals_lock = threading.Lock()


def _log_total(directory: Path) -> int:
    now = time.monotonic()
    with _totals_lock:
        cached = _totals.get(directory)
    if cached and now - cached[0] < _TOTAL_TTL and cached[1] < LOG_TOTAL_LIMIT - _TOTAL_MARGIN:
        return cached[1]
    total = sum(p.stat().st_size for p in directory.glob("*.log"))
    with _totals_lock:
        _totals[directory] = (now, total)
    return total


def _add_log_total(directory: Path, size: int):
    with _totals_lock:
        cached = _totals.get(directory)
        if cached:
            _totals[directory] = (cached[0], cached[1] + size)


def append_log(path: Path, component: str, message: str) -> bool:
    text = "".join(
        f"{datetime.now().astimezone().isoformat(timespec='seconds')} [{component}] {redact(line)}\n"
        for line in str(message).splitlines()
    ).encode("utf-8")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with portalocker.Lock(str(path.parent / ".quota.lock"), timeout=1):
            own = path.stat().st_size if path.exists() else 0
            total = _log_total(path.parent)
            if own + len(text) > LOG_FILE_LIMIT or total + len(text) > LOG_TOTAL_LIMIT:
                return False
            with path.open("ab") as log:
                log.write(text)
            _add_log_total(path.parent, len(text))
        return True
    except OSError, portalocker.LockException:
        return False


@cache
def mac_disk_io():
    """psutilがmacOSで提供しないI/O量をlibprocのRUSAGE_INFO_V2から読む。"""
    import ctypes

    class Usage(ctypes.Structure):
        _fields_ = [
            ("uuid", ctypes.c_uint8 * 16),
            ("usage_and_child_times", ctypes.c_uint64 * 16),
            ("read_bytes", ctypes.c_uint64),
            ("write_bytes", ctypes.c_uint64),
        ]

    read_usage = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True).proc_pid_rusage
    read_usage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.POINTER(Usage)]
    read_usage.restype = ctypes.c_int

    def counts(pid):
        usage = Usage()
        if read_usage(pid, 2, ctypes.byref(usage)) != 0:
            raise OSError(ctypes.get_errno(), "proc_pid_rusage")
        return usage.read_bytes, usage.write_bytes

    return counts


def process_activity(pid: int) -> dict | None:
    try:
        parent = psutil.Process(pid)
        processes = [parent, *parent.children(recursive=True)]
    except psutil.Error:
        return None
    activity = {}
    for process in processes:
        try:
            cpu = process.cpu_times()
            if sys.platform == "darwin":
                reads, writes = mac_disk_io()(process.pid)
            else:
                io = process.io_counters()
                reads, writes = io.read_bytes, io.write_bytes
            activity[(process.pid, process.create_time())] = (cpu.user + cpu.system, reads, writes)
        except psutil.NoSuchProcess:
            continue
        except psutil.Error, AttributeError, OSError:
            # 監視権限がない場合、正常な無出力処理を停止しない。
            return None
    return activity


def activity_changed(previous: dict | None, current: dict | None) -> bool:
    if previous is None or current is None or previous.keys() != current.keys():
        return True
    return any(
        values[1:] != previous[key][1:] or values[0] > previous[key][0]
        for key, values in current.items()
    )
