"""Ghi / đọc cấu hình agent trong etcd mà không cần `kubectl exec ... etcdctl`.

    python tools/etcd_config.py --etcd <IP_MASTER>:32379 put fedora configs/dedup.json
    python tools/etcd_config.py --etcd <IP_MASTER>:32379 put '*' configs/default.json   # mọi host đang sống
    python tools/etcd_config.py --etcd <IP_MASTER>:32379 get fedora
    python tools/etcd_config.py --etcd <IP_MASTER>:32379 list        # config + heartbeat của mọi host
    python tools/etcd_config.py --etcd <IP_MASTER>:32379 del fedora
"""
import argparse
import os
import json
import sys

import etcd3


def _env(key, default):
    """Đọc biến từ môi trường, hoặc từ file .env gần nhất (lab/.env). Sửa IP ở đó cho mọi lab."""
    if os.environ.get(key):
        return os.environ[key]
    d = os.path.dirname(os.path.abspath(__file__))
    for _ in range(4):
        path = os.path.join(d, ".env")
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as f:
                for line in f:
                    k, sep, v = line.strip().partition("=")
                    if sep and k.strip() == key and v.strip():
                        return v.strip().strip("'\"")
            break
        d = os.path.dirname(d)
    return default


IP_FEDORA = _env("HOST_FEDORA", "") or _env("IP_FEDORA", "localhost")  # ưu tiên tên máy (HOST_FEDORA)

CONFIG_PREFIX = "/monitor/config/"
HEARTBEAT_PREFIX = "/monitor/heartbeat/"


def alive_hosts(etcd):
    return sorted(m.key.decode().split("/")[-1] for _, m in etcd.get_prefix(HEARTBEAT_PREFIX))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--etcd", default=f"{IP_FEDORA}:32379")
    ap.add_argument("action", choices=["put", "get", "del", "list"])
    ap.add_argument("host", nargs="?")
    ap.add_argument("file", nargs="?", help="file JSON (put); '-' = đọc từ stdin")
    args = ap.parse_args()

    host, _, port = args.etcd.rpartition(":")
    etcd = etcd3.client(host=host, port=int(port), timeout=5)

    if args.action == "list":
        print("HEARTBEAT (host đang sống):")
        for value, meta in etcd.get_prefix(HEARTBEAT_PREFIX):
            print(f"  {meta.key.decode()}: {value.decode()}")
        print("CONFIG:")
        for value, meta in etcd.get_prefix(CONFIG_PREFIX):
            print(f"  {meta.key.decode()}: {value.decode()}")
        return

    if not args.host:
        sys.exit("thiếu hostname")
    hosts = alive_hosts(etcd) if args.host == "*" else [args.host]
    if not hosts:
        sys.exit("không có host nào đang sống")

    for h in hosts:
        key = CONFIG_PREFIX + h
        if args.action == "get":
            value, _ = etcd.get(key)
            print(f"{key}: {value.decode() if value else '(chưa có, agent dùng mặc định)'}")
        elif args.action == "del":
            etcd.delete(key)
            print(f"deleted {key}")
        else:
            if not args.file:
                sys.exit("thiếu file JSON")
            text = sys.stdin.read() if args.file == "-" else open(args.file, encoding="utf-8").read()
            try:
                json.loads(text)
            except ValueError as exc:
                print(f"cảnh báo: JSON không hợp lệ ({exc}), vẫn ghi để thử agent xử lý lỗi")
            etcd.put(key, text)
            print(f"put {key} <- {args.file}")


if __name__ == "__main__":
    main()
