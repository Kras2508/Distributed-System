"""Lab 4 - Analysis application.

- Đọc dữ liệu (monitor-data) và kết quả lệnh (monitor-result) từ Kafka, in ra stdout.
- Gửi lệnh vào Kafka (monitor-cmd); gRPC server chuyển xuống agent.
- Phân tích tự động (tùy chọn): CPU của host vượt ngưỡng -> tự gửi lệnh chẩn đoán tới host đó.

Lệnh gõ trên terminal:
    <hostname|*> <lệnh>      gửi lệnh, ví dụ: fedora uptime
    summary                  bảng giá trị mới nhất của mọi host
    help | quit

    python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092 --cpu-alert 80
"""
import argparse
import itertools
import json
import signal
import threading
import time

from confluent_kafka import Consumer, Producer

_print_lock = threading.Lock()


def log(msg):
    with _print_lock:
        print(f"{time.strftime('%H:%M:%S')} {msg}", flush=True)


class Analysis:
    def __init__(self, args):
        self.args = args
        self.producer = Producer({"bootstrap.servers": args.kafka, "client.id": "analysis"})
        self.latest = {}                    # host -> {metric: (value, time)}
        self.lock = threading.Lock()
        self.last_alert = {}                # host -> thời điểm tự gửi lệnh gần nhất
        self.ids = itertools.count(1)
        self.run_id = time.strftime("%H%M%S")     # id lệnh không trùng giữa các lần chạy
        self.stop = threading.Event()
        self.pending = {}                   # host -> batch đang gom để in 1 dòng

    # ------------------------------------------------------------ gửi lệnh
    def send_command(self, host, command, reason="manual"):
        cid = f"a{self.run_id}-{next(self.ids)}"
        payload = {"id": cid, "hostname": host, "command": command, "time": int(time.time())}
        self.producer.produce(self.args.cmd_topic, key=host.encode(), value=json.dumps(payload).encode())
        self.producer.flush(5)          # lệnh ít, flush để chắc chắn đã vào Kafka
        log(f"[cmd] ({reason}) id={cid} -> kafka:{self.args.cmd_topic} {host}: {command}")

    # ------------------------------------------------------------ đọc dữ liệu
    def on_data(self, d):
        host, metric, value = d["hostname"], d["metric"], d["value"]
        with self.lock:
            self.latest.setdefault(host, {})[metric] = (value, d["time"])
        is_alert = metric.startswith("alert")
        if is_alert:
            log(f"[ALERT] {host} {metric}={value:g}")
        elif self.args.raw:
            log(f"[data] {time.strftime('%H:%M:%S', time.localtime(d['time']))} "
                f"{host:<12} {metric:<12} {value:>10g}")
        elif not self.args.quiet:
            # Gom các bản ghi cùng (host, time) thành 1 dòng, in khi batch đó đã đủ (xem flush_loop)
            with self.lock:
                batch = self.pending.get(host)
                if batch and batch["time"] != d["time"]:
                    self._print_batch(host, self.pending.pop(host))
                    batch = None
                if batch is None:
                    batch = self.pending[host] = {"time": d["time"], "items": {}}
                batch["items"][metric] = value
                batch["seen"] = time.time()
        # Phân tích tự động: CPU cao -> gửi lệnh chẩn đoán (tối đa 1 lần / cooldown)
        if self.args.cpu_alert and metric == "cpu" and value > self.args.cpu_alert:
            now = time.time()
            if now - self.last_alert.get(host, 0) > self.args.alert_cooldown:
                self.last_alert[host] = now
                self.send_command(host, self.args.alert_cmd, reason=f"auto: cpu={value:g}")

    @staticmethod
    def _print_batch(host, batch):
        values = "  ".join(f"{k}={v:g}" for k, v in batch["items"].items())
        log(f"[data] {host:<10} {values}")

    def flush_loop(self):
        """In batch của mỗi host khi đã 0.5s không có bản ghi mới của batch đó."""
        while not self.stop.is_set():
            time.sleep(0.5)
            with self.lock:
                ready = [h for h, b in self.pending.items() if time.time() - b["seen"] > 0.5]
                for h in ready:
                    self._print_batch(h, self.pending.pop(h))

    def on_result(self, r):
        output = (r.get("output") or "").rstrip()
        body = ("\n" + "\n".join("      " + line for line in output.splitlines())) if output else ""
        log(f"[result] {r.get('hostname')} id={r.get('id')} exit={r.get('exit_code')}{body}")

    def consume_loop(self):
        consumer = Consumer({
            "bootstrap.servers": self.args.kafka,
            "group.id": self.args.group,
            "auto.offset.reset": "earliest" if self.args.from_beginning else "latest",
        })
        consumer.subscribe([self.args.data_topic, self.args.result_topic])
        log(f"[kafka] consuming {self.args.data_topic}, {self.args.result_topic} (group={self.args.group})")
        try:
            while not self.stop.is_set():
                msg = consumer.poll(1.0)
                if msg is None:
                    continue
                if msg.error():
                    log(f"[kafka] {msg.error()}")
                    continue
                try:
                    value = json.loads(msg.value())
                    if msg.topic() == self.args.data_topic:
                        self.on_data(value)
                    else:
                        self.on_result(value)
                except (ValueError, KeyError, TypeError) as exc:
                    log(f"[kafka] bỏ message lỗi ({exc}): {msg.value()!r}")
        finally:
            consumer.close()

    def summary(self):
        with self.lock:
            snap = {h: dict(m) for h, m in self.latest.items()}
        names = sorted({m for ms in snap.values() for m in ms})
        lines = [f"{'HOST':<14}" + "".join(f"{n:>12}" for n in names)]
        for host, ms in sorted(snap.items()):
            lines.append(f"{host:<14}" + "".join(
                f"{format(ms[n][0], 'g') if n in ms else '-':>12}" for n in names))
        with _print_lock:
            print("\n".join(lines) if snap else "(chưa có dữ liệu)", flush=True)

    def console(self):
        log("Gõ '<hostname|*> <lệnh>' để gửi lệnh, 'summary' để xem bảng, 'help'.")
        while True:
            try:
                line = input().strip()
            except EOFError:
                self.stop.wait()
                return
            if not line:
                continue
            if line in ("quit", "exit"):
                return
            if line == "help":
                print(__doc__)
            elif line == "summary":
                self.summary()
            else:
                host, _, command = line.partition(" ")
                if command:
                    self.send_command(host, command)
                else:
                    log("cú pháp: <hostname|*> <lệnh>")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)
    ap = argparse.ArgumentParser(description="Lab 4 analysis application")
    ap.add_argument("--kafka", default="kafka-0:9092,kafka-1:9092")
    ap.add_argument("--data-topic", default="monitor-data")
    ap.add_argument("--cmd-topic", default="monitor-cmd")
    ap.add_argument("--result-topic", default="monitor-result")
    ap.add_argument("--group", default="analysis")
    ap.add_argument("--from-beginning", action="store_true", help="đọc lại dữ liệu cũ")
    ap.add_argument("--quiet", action="store_true",
                    help="không in dữ liệu, chỉ in lệnh, kết quả và cảnh báo (xem dữ liệu bằng 'summary')")
    ap.add_argument("--raw", action="store_true", help="in từng bản ghi (time, hostname, metric, value)")
    ap.add_argument("--cpu-alert", type=float, default=0, help="ngưỡng CPU để tự gửi lệnh (0 = tắt)")
    ap.add_argument("--alert-cmd", default="uptime", help="lệnh tự gửi khi CPU vượt ngưỡng")
    ap.add_argument("--alert-cooldown", type=float, default=60)
    args = ap.parse_args()

    app = Analysis(args)
    threading.Thread(target=app.consume_loop, daemon=True).start()
    threading.Thread(target=app.flush_loop, daemon=True).start()
    try:
        app.console()
    except KeyboardInterrupt:
        pass
    app.stop.set()
    time.sleep(1.2)


if __name__ == "__main__":
    main()
