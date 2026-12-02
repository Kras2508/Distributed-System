"""Lab 3 - server trung tâm = server Lab 2 + etcd.

Gom 2 nguồn thành "global view of system health":
- Metric: gRPC ReportMetrics (như Lab 2).
- Heartbeat: etcd /monitor/heartbeat/* (get_prefix lúc khởi động + watch prefix).

Lệnh gõ trên terminal của server:
    status                         in bảng sức khỏe toàn hệ thống
    list                           agent đang mở command stream
    <hostname> <lệnh>              gửi lệnh shell tới một agent (* = mọi agent)
    config <hostname>              xem cấu hình của agent trong etcd
    config <hostname|*> <json>     ghi cấu hình vào /monitor/config/<hostname>
    config <hostname|*> delete     xóa cấu hình (agent quay về mặc định)
    help | quit
"""
import argparse
import os
import itertools
import json
import queue
import signal
import threading
import time
from concurrent import futures

import etcd3
import grpc

import monitor_pb2 as pb
import monitor_pb2_grpc as pb_grpc
from config_store import connect_etcd
from heartbeat import HEARTBEAT_PREFIX
from metrics import METRIC_NAMES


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

SERVER_OPTIONS = [
    ("grpc.so_reuseport", 0),
    ("grpc.keepalive_time_ms", 10000),
    ("grpc.keepalive_timeout_ms", 5000),
    ("grpc.keepalive_permit_without_calls", 1),
    ("grpc.http2.min_ping_interval_without_data_ms", 5000),
    ("grpc.http2.max_pings_without_data", 0),
]

_print_lock = threading.Lock()


def log(msg):
    with _print_lock:
        print(f"{time.strftime('%H:%M:%S')} {msg}", flush=True)


# ====================================================================== health view
class HealthView:
    """Trạng thái của mọi node. Handler gRPC và callback etcd ghi từ nhiều thread -> có lock."""

    def __init__(self):
        self._lock = threading.Lock()
        self._nodes = {}   # host -> {"status", "last_hb", "hb", "metrics": {name: value}, "last_metric"}

    def _node(self, host):
        return self._nodes.setdefault(host, {"status": "unknown", "last_hb": None, "hb": {},
                                             "metrics": {}, "last_metric": None})

    def heartbeat(self, host, value):
        with self._lock:
            n = self._node(host)
            was = n["status"]
            n["status"], n["last_hb"] = "alive", time.time()
            try:
                n["hb"] = json.loads(value)
            except ValueError:
                n["hb"] = {}
        if was != "alive":
            log(f"[+] node {host} ALIVE (heartbeat)")

    def dead(self, host):
        with self._lock:
            n = self._node(host)
            was, n["status"] = n["status"], "dead"
        if was != "dead":
            log(f"[-] node {host} DEAD (heartbeat key removed / lease expired)")

    def metrics(self, host, items):
        with self._lock:
            n = self._node(host)
            n["metrics"] = dict(items)   # chỉ giữ metric agent đang gửi (config bớt metric thì cột thành "-")
            n["last_metric"] = time.time()

    def table(self):
        def ago(ts):
            return "-" if ts is None else f"{int(time.time() - ts)}s"
        with self._lock:
            rows = sorted(self._nodes.items())
            head = f"{'HOST':<14}{'STATUS':<8}{'HB':>5}{'DATA':>6}{'INTV':>6}  " + \
                   "".join(f"{m:>11}" for m in METRIC_NAMES)
            lines = ["", "=" * len(head), head, "-" * len(head)]
            for host, n in rows:
                stale = n["last_metric"] is None or time.time() - n["last_metric"] > 3 * float(
                    n["hb"].get("interval", 10))
                vals = "".join(
                    f"{'-' if stale or m not in n['metrics'] else format(n['metrics'][m], 'g'):>11}"
                    for m in METRIC_NAMES)
                lines.append(f"{host:<14}{n['status'].upper() if n['status'] == 'dead' else n['status']:<8}"
                             f"{ago(n['last_hb']):>5}{ago(n['last_metric']):>6}"
                             f"{str(n['hb'].get('interval', '-')):>6}  {vals}")
            if not rows:
                lines.append("(chưa có node nào)")
            lines.append("=" * len(head))
        return "\n".join(lines)


def start_heartbeat_watch(etcd, view):
    def on_event(resp):
        if isinstance(resp, Exception):
            log(f"[etcd] watch lỗi: {resp}")
            return
        for ev in resp.events:
            host = ev.key.decode().split("/")[-1]
            if isinstance(ev, etcd3.events.PutEvent):
                view.heartbeat(host, ev.value.decode())
            elif isinstance(ev, etcd3.events.DeleteEvent):
                view.dead(host)

    # Watch trước rồi mới get_prefix: watch chỉ thấy thay đổi từ lúc bắt đầu,
    # nên phải đọc các node đã sống sẵn (server khởi động sau agent).
    watch_id = etcd.add_watch_prefix_callback(HEARTBEAT_PREFIX, on_event)
    for value, meta in etcd.get_prefix(HEARTBEAT_PREFIX):
        view.heartbeat(meta.key.decode().split("/")[-1], value.decode())
    return watch_id


# ====================================================================== gRPC (như Lab 2)
class AgentRegistry:
    def __init__(self):
        self._lock = threading.Lock()
        self._queues = {}

    def add(self, host, q):
        with self._lock:
            self._queues[host] = q

    def remove(self, host, q):
        with self._lock:
            if self._queues.get(host) is q:
                del self._queues[host]

    def hosts(self):
        with self._lock:
            return sorted(self._queues)

    def send(self, host, request):
        with self._lock:
            targets = list(self._queues.items()) if host == "*" else \
                [(host, self._queues[host])] if host in self._queues else []
        for _, q in targets:
            q.put(request)
        return [h for h, _ in targets]


class MonitorServicer(pb_grpc.MonitorServicer):
    def __init__(self, registry, view, quiet=False):
        self.registry = registry
        self.view = view
        self.quiet = quiet

    def ReportMetrics(self, request, context):
        if request.metrics:
            m0 = request.metrics[0]
            self.view.metrics(m0.hostname, {m.metric: m.value for m in request.metrics})
            if not self.quiet:
                values = "  ".join(f"{m.metric}={m.value:g}" for m in request.metrics)
                log(f"[metric] {m0.hostname:<12} t={m0.time}  {values}")
        return pb.Ack(ok=True)

    def CommandStream(self, request_iterator, context):
        try:
            hello = next(request_iterator)
        except (StopIteration, grpc.RpcError):
            return
        host = hello.hostname or context.peer()
        q = queue.Queue()
        self.registry.add(host, q)
        log(f"[stream] agent {host} connected ({context.peer()})")

        def reader():
            try:
                for resp in request_iterator:
                    self.on_result(resp)
            except grpc.RpcError:
                pass
            finally:
                q.put(None)

        threading.Thread(target=reader, daemon=True).start()
        try:
            while context.is_active():
                try:
                    item = q.get(timeout=1.0)
                except queue.Empty:
                    continue
                if item is None:
                    break
                yield item
        finally:
            self.registry.remove(host, q)
            log(f"[stream] agent {host} disconnected")

    def on_result(self, resp):
        output = resp.output.rstrip()
        body = ("\n" + "\n".join("      " + line for line in output.splitlines())) if output else ""
        log(f"[result] {resp.hostname} id={resp.id} exit={resp.exit_code}{body}")


# ====================================================================== console
def handle_config(etcd, view, registry, args):
    host, _, rest = args.partition(" ")
    rest = rest.strip()
    if not host:
        log("cú pháp: config <hostname> [json|delete]")
        return
    if host == "*":
        with view._lock:
            known = set(view._nodes)
        hosts = sorted(known | set(registry.hosts()))
    else:
        hosts = [host]
    if not rest:
        for h in hosts:
            value, _ = etcd.get(CONFIG_PREFIX + h)
            log(f"[config] {h}: {value.decode() if value else '(chưa có, agent dùng mặc định)'}")
        return
    if rest == "delete":
        for h in hosts:
            etcd.delete(CONFIG_PREFIX + h)
            log(f"[config] {h}: deleted")
        return
    try:
        json.loads(rest)
    except ValueError as exc:
        log(f"[config] cảnh báo: JSON không hợp lệ ({exc}), vẫn ghi để thử agent xử lý lỗi")
    for h in hosts:
        etcd.put(CONFIG_PREFIX + h, rest)
        log(f"[config] {h}: put {rest}")


def console(registry, view, etcd):
    counter = itertools.count(1)
    log("Gõ 'help' để xem lệnh.")
    while True:
        try:
            line = input().strip()
        except EOFError:
            return
        if not line:
            continue
        cmd, _, rest = line.partition(" ")
        if cmd in ("quit", "exit"):
            return
        if cmd == "help":
            print(__doc__)
        elif cmd == "status":
            with _print_lock:
                print(view.table(), flush=True)
        elif cmd == "list":
            log(f"agents: {registry.hosts() or '(none)'}")
        elif cmd == "config":
            try:
                handle_config(etcd, view, registry, rest)
            except Exception as exc:
                log(f"[config] lỗi etcd: {exc}")
        elif not rest:
            log("cú pháp: <hostname|*> <lệnh>   (gõ help)")
        else:
            req = pb.CommandRequest(id=f"c{next(counter)}", command=rest)
            sent = registry.send(cmd, req)
            log(f"[cmd] id={req.id} -> {', '.join(sent)}: {rest}" if sent else
                f"[cmd] không có agent '{cmd}'. Đang kết nối: {registry.hosts()}")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)   # `kill <pid>` tắt gọn như Ctrl+C
    ap = argparse.ArgumentParser(description="Lab 3 monitoring server (gRPC + etcd)")
    ap.add_argument("--port", type=int, default=50051)
    ap.add_argument("--etcd", default=f"{IP_FEDORA}:32379", help="host:port của etcd (mặc định NodePort trên IP_FEDORA)")
    ap.add_argument("--table-interval", type=float, default=20,
                    help="tự in bảng sức khỏe mỗi N giây (0 = tắt)")
    ap.add_argument("--quiet", action="store_true", help="không in từng batch metric")
    args = ap.parse_args()

    etcd = connect_etcd(args.etcd, log=log)
    view = HealthView()
    registry = AgentRegistry()
    watch_id = start_heartbeat_watch(etcd, view)

    server = grpc.server(futures.ThreadPoolExecutor(max_workers=32), options=SERVER_OPTIONS)
    pb_grpc.add_MonitorServicer_to_server(MonitorServicer(registry, view, args.quiet), server)
    if server.add_insecure_port(f"0.0.0.0:{args.port}") == 0:
        raise SystemExit(f"Không mở được cổng {args.port} (đang có tiến trình khác dùng?)")
    server.start()
    log(f"server listening on 0.0.0.0:{args.port}, etcd {args.etcd}")

    if args.table_interval > 0:
        def printer():
            while True:
                time.sleep(args.table_interval)
                with _print_lock:
                    print(view.table(), flush=True)
        threading.Thread(target=printer, daemon=True).start()

    try:
        console(registry, view, etcd)
    except KeyboardInterrupt:
        pass
    log("stopping server")
    etcd.cancel_watch(watch_id)
    server.stop(1)


if __name__ == "__main__":
    main()
