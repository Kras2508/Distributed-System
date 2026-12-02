"""Lab 4 - Monitor Agent = Collect Module + Plugin Module + RPC Module (Figure 1 PDF Lab 4).

- Collect Module  (collect.py):        thu thập metric localhost (Lab 2).
- Plugin Module   (plugin_manager.py): chạy chuỗi plugin theo cấu hình (Lab 4).
- RPC Module      (file này):          gửi dữ liệu + nhận lệnh qua gRPC (Lab 2).
- Cấu hình real-time từ etcd /monitor/config/<HOSTNAME> + heartbeat (Lab 3).

Chạy từ bất kỳ thư mục nào:
    python agent/agent.py --server <IP_MASTER>:50051 --etcd <IP_MASTER>:32379
    python agent/agent.py --server localhost:50051 --etcd localhost:2379 --hostname test-a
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

import collect
import monitor_pb2 as pb
import monitor_pb2_grpc as pb_grpc
from config_store import ConfigStore, connect_etcd
from heartbeat import Heartbeat
from plugin_manager import PluginManager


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

CHANNEL_OPTIONS = [
    ("grpc.keepalive_time_ms", 10000),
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
        self.iface = args.interface or collect.default_interface()
        self.channel = grpc.insecure_channel(args.server, options=CHANNEL_OPTIONS)
        self.stub = pb_grpc.MonitorStub(self.channel)
        self.stop = threading.Event()
        self.sent = self.collected = 0

        self.etcd = connect_etcd(args.etcd, log=log)
        self.plugins = PluginManager(log=log)
        self.config = ConfigStore(self.etcd, CONFIG_PREFIX + self.host, log=log)
        # Mỗi lần cấu hình đổi: đồng bộ danh sách plugin (chạy trong thread watch của etcd3).
        self.config.on_change(self._on_config_change)
        self.heartbeat = Heartbeat(self.etcd, self.host, ttl=args.ttl, log=log, info=self._hb_info)

    def _on_config_change(self, old, new):
        if old.get("plugins") != new.get("plugins") or old.get("plugin_config") != new.get("plugin_config"):
            self.plugins.sync(new.get("plugins", []), new.get("plugin_config", {}))

    def _hb_info(self):
        cfg = self.config.get()
        return {"interval": cfg["interval"], "plugins": cfg.get("plugins", []),
                "sent": self.sent, "collected": self.collected}

    # ------------------------------------------------------------ Collect -> Plugin -> RPC
    def metric_loop(self):
        while not self.stop.is_set():
            started = time.time()
            cfg = self.config.get()
            values = collect.collect(cfg["metrics"], self.iface)                     # Collect
            now = int(time.time())
            records = [{"time": now, "hostname": self.host, "metric": k, "value": float(v)}
                       for k, v in values.items()]
            self.collected += len(records)
            records = self.plugins.run(records)                                       # Plugin
            if records:
                batch = pb.MetricBatch(metrics=[
                    pb.Metric(time=int(r["time"]), hostname=self.host, metric=str(r["metric"]),
                              value=float(r["value"])) for r in records])
                try:
                    self.stub.ReportMetrics(batch, timeout=5)                         # RPC
                    self.sent += len(records)
                    if not self.args.quiet:
                        log(f"[data] sent {len(records)}/{len(values)}: "
                            + "  ".join(f"{r['metric']}={r['value']:g}" for r in records))
                except grpc.RpcError as e:
                    log(f"[data] send failed: {e.code().name}")
            else:
                if not self.args.quiet:
                    log(f"[data] plugin lọc hết {len(values)} bản ghi, không gửi")
            remaining = max(0.0, cfg["interval"] - (time.time() - started))
            if self.config.wait(remaining):
                log("[data] cấu hình đổi -> áp dụng ngay")

    # ------------------------------------------------------------ command (gRPC bidi stream)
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
                yield pb.CommandResponse(hostname=self.host)
                while True:
                    item = outq.get()
                    if item is None:
                        return
                    yield item

            try:
                log(f"[stream] opening command stream to {self.args.server}")
                for req in self.stub.CommandStream(outgoing()):
                    threading.Thread(target=self.execute, args=(req, outq), daemon=True).start()
                log("[stream] closed by server")
            except grpc.RpcError as e:
                log(f"[stream] {e.code().name}, reconnect in 3s")
            finally:
                outq.put(None)
            self.stop.wait(3)

    def run(self):
        log(f"agent '{self.host}' -> gRPC {self.args.server}, etcd {self.args.etcd}, "
            f"interface={self.iface}")
        self.config.start()          # nạp cấu hình -> listener nạp plugin
        self.heartbeat.start()
        threading.Thread(target=self.metric_loop, daemon=True).start()
        try:
            self.command_loop()
        except KeyboardInterrupt:
            pass
        finally:
            self.stop.set()
            self.config.stop()
            self.plugins.finalize_all()
            self.heartbeat.stop()
            self.channel.close()
            log(f"agent stopped (collected={self.collected}, sent={self.sent})")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)
    ap = argparse.ArgumentParser(description="Lab 4 monitor agent")
    ap.add_argument("--server", default=f"{IP_FEDORA}:50051", help="host:port của gRPC server (mặc định từ lab/.env)")
    ap.add_argument("--etcd", default=f"{IP_FEDORA}:32379", help="host:port của etcd (mặc định NodePort trên IP_FEDORA)")
    ap.add_argument("--interface", help="card mạng, mặc định lấy theo default route")
    ap.add_argument("--hostname", help="ghi đè hostname (để chạy nhiều agent trên 1 máy)")
    ap.add_argument("--ttl", type=int, default=10, help="TTL heartbeat (giây)")
    ap.add_argument("--cmd-timeout", type=float, default=15)
    ap.add_argument("--quiet", action="store_true",
                    help="không in mỗi lần gửi dữ liệu; vẫn in config, plugin, lệnh và lỗi")
    Agent(ap.parse_args()).run()


if __name__ == "__main__":
    main()
