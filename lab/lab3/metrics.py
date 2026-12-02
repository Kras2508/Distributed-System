"""Thu thập 6 metric Linux.

Ưu tiên dùng đúng lệnh của PDF Lab 2 (free, top, iostat, ifstat). Nếu máy thiếu công cụ
hoặc output không hợp lệ thì đọc thẳng /proc và /sys ("everything is a file").
"""
import os
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

METRIC_NAMES = ["cpu", "memory", "disk read", "disk write", "net in", "net out"]

# LC_ALL=C để số thập phân luôn dùng dấu chấm (máy để locale tiếng Việt sẽ in "97,0").
_ENV = dict(os.environ, LC_ALL="C", LANG="C")


def sh(command, timeout=10):
    """Chạy lệnh shell, trả về stdout (chuỗi rỗng nếu lỗi hoặc quá thời gian)."""
    try:
        result = subprocess.run(command, shell=True, capture_output=True, text=True,
                                timeout=timeout, env=_ENV)
        return result.stdout.strip()
    except (subprocess.TimeoutExpired, OSError):
        return ""


def _floats(text, count):
    """Lấy `count` số đầu tiên của dòng đầu tiên, None nếu không đủ."""
    try:
        parts = text.splitlines()[0].split()
        return [float(x) for x in parts[:count]] if len(parts) >= count else None
    except (ValueError, IndexError):
        return None


def default_interface():
    """Card mạng của default route, ví dụ wlp3s0 hoặc ens33."""
    out = sh("ip route show default")
    parts = out.split()
    if "dev" in parts:
        return parts[parts.index("dev") + 1]
    for name in sorted(os.listdir("/sys/class/net")):
        if name != "lo":
            return name
    return "lo"


# ---------------------------------------------------------------- memory
def memory_percent():
    v = _floats(sh("free | awk '/^Mem:/ { printf(\"%.2f\\n\", $3/$2 * 100) }'"), 1)
    return round(v[0], 2) if v else None


# ---------------------------------------------------------------- cpu
def _cpu_from_proc(delay=0.5):
    def read():
        with open("/proc/stat") as f:
            vals = [int(x) for x in f.readline().split()[1:]]
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)  # idle + iowait
        return idle, sum(vals)
    i1, t1 = read()
    time.sleep(delay)
    i2, t2 = read()
    return round(100.0 * (1 - (i2 - i1) / max(t2 - t1, 1)), 2)


def cpu_percent():
    v = _floats(sh("top -bn1 | grep 'Cpu(s)' | awk '{print 100 - $8}'"), 1)
    # Khi "us" đạt 100.0, top in "%Cpu(s):100.0 us," làm lệch cột -> dùng /proc/stat
    if v and 0 <= v[0] <= 100:
        return round(v[0], 2)
    return _cpu_from_proc()


# ---------------------------------------------------------------- disk
def _disk_from_proc(delay=1.0):
    """KB/s đọc và ghi, chỉ tính ổ đĩa thật (bỏ loop, ram, zram, dm-*)."""
    disks = {d for d in os.listdir("/sys/block")
             if not d.startswith(("loop", "ram", "zram", "dm-", "sr"))}

    def read():
        r = w = 0
        with open("/proc/diskstats") as f:
            for line in f:
                p = line.split()
                if len(p) > 9 and p[2] in disks:
                    r += int(p[5])   # sectors read (512 byte)
                    w += int(p[9])   # sectors written
        return r, w
    r1, w1 = read()
    time.sleep(delay)
    r2, w2 = read()
    return round((r2 - r1) * 512 / 1024 / delay, 2), round((w2 - w1) * 512 / 1024 / delay, 2)


def disk_kbps():
    """(read, write) KB/s trong 1 giây vừa qua."""
    if shutil.which("iostat"):
        # Báo cáo 1 của iostat là trung bình từ lúc boot, nên chỉ lấy các dòng sau tiêu đề
        # "Device" thứ 2. Đếm "Device" thay vì NR>7 để đúng với mọi số lượng ổ đĩa.
        out = sh("iostat -d -k 1 2 | awk '/^Device/{n++; next} "
                 "n==2 && NF && $1 !~ /^(loop|zram|dm-)/ {r+=$3; w+=$4} END {print r+0, w+0}'")
        v = _floats(out, 2)
        if v:
            return round(v[0], 2), round(v[1], 2)
    return _disk_from_proc()


# ---------------------------------------------------------------- network
def _net_from_sys(iface, delay=1.0):
    base = f"/sys/class/net/{iface}/statistics/"

    def read():
        with open(base + "rx_bytes") as f1, open(base + "tx_bytes") as f2:
            return int(f1.read()), int(f2.read())
    rx1, tx1 = read()
    time.sleep(delay)
    rx2, tx2 = read()
    return round((rx2 - rx1) / 1024 / delay, 2), round((tx2 - tx1) / 1024 / delay, 2)


def net_kbps(iface):
    """(in, out) KB/s. Fedora: /usr/bin/ifstat là của iproute (không nhận -i),
    bản ifstat thật tên là ifstat-ifstat. Không có thì đọc /sys/class/net."""
    for tool in ("ifstat-ifstat", "ifstat"):
        if shutil.which(tool):
            v = _floats(sh(f"{tool} -i {iface} 1 1 2>/dev/null | awk 'NR>2 {{print $1, $2}}'"), 2)
            if v:
                return round(v[0], 2), round(v[1], 2)
    return _net_from_sys(iface)


# ---------------------------------------------------------------- tổng hợp
_pool = ThreadPoolExecutor(max_workers=4)


def collect(names=None, iface=None):
    """Trả về dict {metric: value} cho các metric được yêu cầu.
    Disk và net mỗi loại mất khoảng 1 giây nên chạy song song."""
    names = METRIC_NAMES if names is None else names
    iface = iface or default_interface()
    jobs = {}
    if "cpu" in names:
        jobs["cpu"] = _pool.submit(cpu_percent)
    if "memory" in names:
        jobs["memory"] = _pool.submit(memory_percent)
    if "disk read" in names or "disk write" in names:
        jobs["disk"] = _pool.submit(disk_kbps)
    if "net in" in names or "net out" in names:
        jobs["net"] = _pool.submit(net_kbps, iface)

    result = {}
    for key, fut in jobs.items():
        try:
            value = fut.result(timeout=15)
        except Exception as exc:  # một metric lỗi không làm hỏng các metric khác
            print(f"[metrics] {key} failed: {exc}")
            continue
        if key == "disk" and value:
            result["disk read"], result["disk write"] = value
        elif key == "net" and value:
            result["net in"], result["net out"] = value
        elif value is not None:
            result[key] = value
    return {k: v for k, v in result.items() if k in names}


if __name__ == "__main__":
    iface = default_interface()
    print(f"interface: {iface}")
    print(f"iostat: {shutil.which('iostat')}, ifstat-ifstat: {shutil.which('ifstat-ifstat')}")
    t = time.time()
    print(collect(iface=iface))
    print(f"took {time.time() - t:.2f}s")
