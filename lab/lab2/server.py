"""Lab 2 - gRPC monitoring server.

- ReportMetrics: nhận metric định kỳ từ các agent và in ra.
- CommandStream: bidirectional streaming, đẩy lệnh xuống agent theo sự kiện.

Lệnh gõ trên terminal của server:
    list                    liệt kê agent đang kết nối
    <hostname> <lệnh>       gửi lệnh shell tới một agent, ví dụ: fedora uptime
    * <lệnh>                gửi tới mọi agent
    help | quit
"""
import argparse
import itertools
import queue
import signal
import threading
import time
from concurrent import futures

import grpc

import monitor_pb2 as pb
import monitor_pb2_grpc as pb_grpc

SERVER_OPTIONS = [
    ("grpc.so_reuseport", 0),                    # cổng đã bị chiếm thì báo lỗi, không chạy chồng
    ("grpc.keepalive_time_ms", 10000),          # ping agent mỗi 10s để phát hiện agent mất mạng
    ("grpc.keepalive_timeout_ms", 5000),
    ("grpc.keepalive_permit_without_calls", 1),
    ("grpc.http2.min_ping_interval_without_data_ms", 5000),  # cho phép agent ping 10s/lần
    ("grpc.http2.max_pings_without_data", 0),
]

_print_lock = threading.Lock()


def log(msg):
    with _print_lock:
        print(f"{time.strftime('%H:%M:%S')} {msg}", flush=True)


class AgentRegistry:
    """hostname -> Queue chứa CommandRequest chờ gửi. Truy cập từ nhiều thread nên có lock."""

    def __init__(self):
        self._lock = threading.Lock()
        self._queues = {}

    def add(self, host, q):
        with self._lock:
            self._queues[host] = q   # cùng hostname kết nối lại thì thay stream cũ

    def remove(self, host, q):
        with self._lock:
            if self._queues.get(host) is q:
                del self._queues[host]

    def hosts(self):
        with self._lock:
            return sorted(self._queues)

    def send(self, host, request):
        """Trả về danh sách host đã nhận lệnh."""
        with self._lock:
            targets = list(self._queues.items()) if host == "*" else \
                [(host, self._queues[host])] if host in self._queues else []
        for _, q in targets:
            q.put(request)
        return [h for h, _ in targets]


class MonitorServicer(pb_grpc.MonitorServicer):
    def __init__(self, registry, raw=False, quiet=False):
        self.registry = registry
        self.raw = raw
        self.quiet = quiet
        self.latest = {}                 # (hostname, metric) -> (time, value)
        self.latest_lock = threading.Lock()

    def ReportMetrics(self, request, context):
        if not request.metrics:
            return pb.Ack(ok=True)
        with self.latest_lock:
            for m in request.metrics:
                self.latest[(m.hostname, m.metric)] = (m.time, m.value)
        if self.quiet:
            pass
        elif self.raw:
            for m in request.metrics:
                log(f"({m.time}, {m.hostname}, {m.metric}, {m.value})")
        else:
            m0 = request.metrics[0]
            values = "  ".join(f"{m.metric}={m.value:g}" for m in request.metrics)
            log(f"[metric] {m0.hostname:<12} t={m0.time}  {values}")
        return pb.Ack(ok=True)

    def CommandStream(self, request_iterator, context):
        # Tin nhắn đầu tiên cho biết stream này của máy nào.
        try:
            hello = next(request_iterator)
        except (StopIteration, grpc.RpcError):
            return
        host = hello.hostname or context.peer()
        q = queue.Queue()
        self.registry.add(host, q)
        log(f"[+] agent {host} connected ({context.peer()})")

        # Đọc kết quả ở thread riêng, để vòng lặp bên dưới rảnh tay gửi lệnh.
        def reader():
            try:
                for resp in request_iterator:
                    self.on_result(resp)
            except grpc.RpcError:
                pass
            finally:
                q.put(None)      # đánh thức vòng gửi để kết thúc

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
            log(f"[-] agent {host} disconnected")

    def on_result(self, resp):
        output = resp.output.rstrip()
        body = ("\n" + "\n".join("      " + line for line in output.splitlines())) if output else ""
        log(f"[result] {resp.hostname} id={resp.id} exit={resp.exit_code}{body}")


def console(registry):
    counter = itertools.count(1)
    log("Gõ 'help' để xem lệnh.")
    while True:
        try:
            line = input().strip()
        except EOFError:
            return
        if not line:
            continue
        if line in ("quit", "exit"):
            return
        if line == "help":
            print(__doc__)
            continue
        if line == "list":
            log(f"agents: {registry.hosts() or '(none)'}")
            continue
        host, _, command = line.partition(" ")
        if not command:
            log("cú pháp: <hostname|*> <lệnh>")
            continue
        req = pb.CommandRequest(id=f"c{next(counter)}", command=command)
        sent = registry.send(host, req)
        if sent:
            log(f"[cmd] id={req.id} -> {', '.join(sent)}: {command}")
        else:
            log(f"[cmd] không có agent '{host}'. Đang kết nối: {registry.hosts()}")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)   # `kill <pid>` tắt gọn như Ctrl+C
    ap = argparse.ArgumentParser(description="Lab 2 gRPC monitoring server")
    ap.add_argument("--port", type=int, default=50051)
    ap.add_argument("--raw", action="store_true", help="in từng bản ghi (time, hostname, metric, value)")
    ap.add_argument("--quiet", action="store_true", help="không in metric, chỉ in kết nối và kết quả lệnh")
    args = ap.parse_args()

    registry = AgentRegistry()
    # Mỗi CommandStream giữ 1 thread suốt thời gian sống -> max_workers phải lớn hơn hẳn số agent.
    server = grpc.server(futures.ThreadPoolExecutor(max_workers=32), options=SERVER_OPTIONS)
    pb_grpc.add_MonitorServicer_to_server(MonitorServicer(registry, args.raw, args.quiet), server)
    if server.add_insecure_port(f"0.0.0.0:{args.port}") == 0:
        raise SystemExit(f"Không mở được cổng {args.port} (đang có tiến trình khác dùng?)")
    server.start()
    log(f"server listening on 0.0.0.0:{args.port}")
    try:
        console(registry)
    except KeyboardInterrupt:
        pass
    log("stopping server")
    server.stop(1)


if __name__ == "__main__":
    main()
