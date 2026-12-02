"""Lab 2 - monitoring agent (client).

- Thread metric: định kỳ thu thập 6 metric và gửi ReportMetrics.
- Luồng chính: mở CommandStream một lần, nhận lệnh từ server, chạy rồi trả kết quả.
  Mất kết nối thì tự nối lại sau 3 giây.

Ví dụ:
    python client.py --server 192.168.1.10:50051 --interval 5
    python client.py --server localhost:50051 --hostname test-a     # giả lập máy thứ 2
"""
import argparse
import os
import queue
import signal
import socket
import subprocess
import threading
import time

import grpc

import metrics
import monitor_pb2 as pb
import monitor_pb2_grpc as pb_grpc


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

CHANNEL_OPTIONS = [
    ("grpc.keepalive_time_ms", 10000),      # phát hiện server chết/mất mạng trong ~15s
    ("grpc.keepalive_timeout_ms", 5000),
    ("grpc.keepalive_permit_without_calls", 1),
    ("grpc.http2.max_pings_without_data", 0),
]

_print_lock = threading.Lock()


def log(msg):
    with _print_lock:
        print(f"{time.strftime('%H:%M:%S')} {msg}", flush=True)


class Agent:
    def __init__(self, args):
        self.args = args
        self.host = args.hostname or socket.gethostname()
        self.iface = args.interface or metrics.default_interface()
        self.channel = grpc.insecure_channel(args.server, options=CHANNEL_OPTIONS)
        self.stub = pb_grpc.MonitorStub(self.channel)
        self.stop = threading.Event()

    # ------------------------------------------------------------ metric
    def metric_loop(self):
        while not self.stop.is_set():
            started = time.time()
            values = metrics.collect(metrics.METRIC_NAMES, self.iface)
            now = int(time.time())
            batch = pb.MetricBatch(metrics=[
                pb.Metric(time=now, hostname=self.host, metric=k, value=v) for k, v in values.items()
            ])
            try:
                self.stub.ReportMetrics(batch, timeout=5)   # unary: nên có timeout
                if not self.args.quiet:
                    log(f"[metric] sent {len(values)}: " + "  ".join(f"{k}={v:g}" for k, v in values.items()))
            except grpc.RpcError as e:
                log(f"[metric] send failed: {e.code().name}")
            self.stop.wait(max(0.0, self.args.interval - (time.time() - started)))

    # ------------------------------------------------------------ command
    def execute(self, req, outq):
        log(f"[cmd] id={req.id} run: {req.command}")
        try:
            r = subprocess.run(req.command, shell=True, capture_output=True, text=True,
                               timeout=self.args.cmd_timeout)
            code, output = r.returncode, r.stdout + r.stderr
        except subprocess.TimeoutExpired:
            code, output = -1, f"timeout after {self.args.cmd_timeout}s"
        except Exception as exc:
            code, output = -1, f"error: {exc}"
        if len(output) > 4000:
            output = output[:4000] + "\n...(truncated)"
        outq.put(pb.CommandResponse(id=req.id, hostname=self.host, exit_code=code, output=output))
        log(f"[cmd] id={req.id} done, exit={code}")

    def command_loop(self):
        while not self.stop.is_set():
            outq = queue.Queue()

            def outgoing():
                yield pb.CommandResponse(hostname=self.host)   # tin đầu: báo hostname
                while True:
                    item = outq.get()
                    if item is None:
                        return
                    yield item

            try:
                log(f"[stream] opening command stream to {self.args.server}")
                # KHÔNG đặt timeout cho stream này: nó phải sống suốt thời gian chạy.
                for req in self.stub.CommandStream(outgoing()):
                    # Chạy lệnh ở thread riêng để lệnh lâu không chặn việc nhận lệnh khác.
                    threading.Thread(target=self.execute, args=(req, outq), daemon=True).start()
                log("[stream] closed by server")
            except grpc.RpcError as e:
                log(f"[stream] {e.code().name}, reconnect in 3s")
            finally:
                outq.put(None)
            self.stop.wait(3)

    def run(self):
        log(f"agent '{self.host}' -> {self.args.server}, interface={self.iface}, "
            f"interval={self.args.interval}s")
        threading.Thread(target=self.metric_loop, daemon=True).start()
        try:
            self.command_loop()
        except KeyboardInterrupt:
            pass
        finally:
            self.stop.set()
            self.channel.close()
            log("agent stopped")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)   # `kill <pid>` tắt gọn như Ctrl+C
    ap = argparse.ArgumentParser(description="Lab 2 monitoring agent")
    ap.add_argument("--server", default=f"{IP_FEDORA}:50051", help="host:port của server (mặc định lấy IP_FEDORA trong lab/.env)")
    ap.add_argument("--interface", help="card mạng, mặc định lấy theo default route")
    ap.add_argument("--interval", type=float, default=5, help="chu kỳ gửi metric (giây)")
    ap.add_argument("--hostname", help="ghi đè hostname (để chạy nhiều agent trên 1 máy)")
    ap.add_argument("--cmd-timeout", type=float, default=15, help="thời gian tối đa của 1 lệnh")
    ap.add_argument("--quiet", action="store_true", help="không in mỗi lần gửi metric")
    Agent(ap.parse_args()).run()


if __name__ == "__main__":
    main()
