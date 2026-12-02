"""Lab 4 - gRPC server làm broker giữa các agent và Kafka.

    agent --ReportMetrics--> server --produce--> Kafka [monitor-data]   --> analysis app
    agent <--CommandStream-- server <--consume-- Kafka [monitor-cmd]    <-- analysis app
    agent --CommandResponse> server --produce--> Kafka [monitor-result] --> analysis app

Lệnh gõ trên terminal (để kiểm tra, không bắt buộc):
    list                     agent đang kết nối
    <hostname|*> <lệnh>      gửi lệnh trực tiếp, không qua Kafka
    help | quit

Chạy trên master (có /etc/hosts cho kafka-0, kafka-1):
    python server/server.py --kafka kafka-0:9092,kafka-1:9092
"""
import argparse
import itertools
import json
import queue
import signal
import threading
import time
from concurrent import futures

import grpc
from confluent_kafka import Consumer, KafkaException, Producer

import monitor_pb2 as pb
import monitor_pb2_grpc as pb_grpc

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


class KafkaBridge:
    def __init__(self, args):
        self.args = args
        # Producer dùng chung cho mọi thread (confluent_kafka thread-safe).
        self.producer = Producer({"bootstrap.servers": args.kafka, "client.id": "grpc-broker",
                                  "linger.ms": 20})
        self._poller = threading.Thread(target=self._poll_loop, daemon=True)
        self._poller.start()

    def _poll_loop(self):
        while True:
            self.producer.poll(0.5)       # chạy delivery callback

    @staticmethod
    def _on_delivery(err, msg):
        if err is not None:
            log(f"[kafka] gửi vào {msg.topic()} thất bại: {err}")

    def produce(self, topic, key, value):
        try:
            # KHÔNG flush ở đây: flush chờ Kafka xác nhận, làm chậm mọi agent.
            self.producer.produce(topic, key=key.encode(), value=json.dumps(value).encode(),
                                  callback=self._on_delivery)
        except (BufferError, KafkaException) as exc:
            log(f"[kafka] không đưa được vào hàng đợi {topic}: {exc}")

    def close(self):
        left = self.producer.flush(5)
        if left:
            log(f"[kafka] còn {left} message chưa gửi được")


class MonitorServicer(pb_grpc.MonitorServicer):
    def __init__(self, registry, kafka, args):
        self.registry = registry
        self.kafka = kafka
        self.args = args

    def ReportMetrics(self, request, context):
        if not request.metrics:
            return pb.Ack(ok=True)
        host = request.metrics[0].hostname
        for m in request.metrics:
            # key = hostname: mọi bản ghi của 1 agent vào cùng partition -> giữ thứ tự
            self.kafka.produce(self.args.data_topic, m.hostname,
                               {"time": m.time, "hostname": m.hostname, "metric": m.metric,
                                "value": m.value})
        if not self.args.quiet:
            log(f"[data] {host:<12} {len(request.metrics)} records -> kafka:{self.args.data_topic}")
        return pb.Ack(ok=True)

    def CommandStream(self, request_iterator, context):
        try:
            hello = next(request_iterator)
        except (StopIteration, grpc.RpcError):
            return
        host = hello.hostname or context.peer()
        q = queue.Queue()
        self.registry.add(host, q)
        log(f"[+] agent {host} connected ({context.peer()})")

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
            log(f"[-] agent {host} disconnected")

    def on_result(self, resp):
        log(f"[result] {resp.hostname} id={resp.id} exit={resp.exit_code} -> kafka:{self.args.result_topic}")
        self.kafka.produce(self.args.result_topic, resp.hostname,
                           {"id": resp.id, "hostname": resp.hostname, "exit_code": resp.exit_code,
                            "output": resp.output, "time": int(time.time())})


def command_consumer(args, registry, kafka, stop):
    """Thread đọc lệnh từ Kafka [monitor-cmd] và chuyển xuống đúng agent qua gRPC stream."""
    consumer = Consumer({
        "bootstrap.servers": args.kafka,
        "group.id": "grpc-broker",
        # earliest: lần đầu vào group không bị mất lệnh gửi trong lúc chờ gán partition.
        # Lệnh cũ hơn --cmd-max-age bị bỏ (xem bên dưới) nên không chạy lại lệnh cũ.
        # Khởi động lại server thì đọc tiếp từ offset đã commit.
        "auto.offset.reset": "earliest",
        "enable.auto.commit": True,
    })
    consumer.subscribe([args.cmd_topic])
    log(f"[kafka] listening for commands on {args.cmd_topic}")
    try:
        while not stop.is_set():
            msg = consumer.poll(1.0)
            if msg is None:
                continue
            if msg.error():
                log(f"[kafka] consumer: {msg.error()}")
                continue
            try:
                cmd = json.loads(msg.value())
                host, command = cmd["hostname"], cmd["command"]
                cid = str(cmd.get("id", f"k{msg.offset()}"))
            except (ValueError, KeyError, TypeError) as exc:
                log(f"[kafka] bỏ lệnh sai định dạng ({exc}): {msg.value()!r}")
                continue
            age = time.time() - msg.timestamp()[1] / 1000.0
            if args.cmd_max_age and age > args.cmd_max_age:
                log(f"[cmd] bỏ lệnh cũ id={cid} ({age:.0f}s trước): {command}")
                continue
            sent = registry.send(host, pb.CommandRequest(id=cid, command=command))
            if sent:
                log(f"[cmd] kafka id={cid} -> {', '.join(sent)}: {command}")
            else:
                log(f"[cmd] id={cid}: không có agent '{host}'")
                kafka.produce(args.result_topic, host,
                              {"id": cid, "hostname": host, "exit_code": -1,
                               "output": f"agent '{host}' không kết nối với gRPC server",
                               "time": int(time.time())})
    finally:
        consumer.close()


def console(registry):
    counter = itertools.count(1)
    while True:
        try:
            line = input().strip()
        except EOFError:
            threading.Event().wait()       # không có stdin (chạy nền): chạy mãi
        if not line:
            continue
        if line in ("quit", "exit"):
            return
        if line == "help":
            print(__doc__)
        elif line == "list":
            log(f"agents: {registry.hosts() or '(none)'}")
        else:
            host, _, command = line.partition(" ")
            if not command:
                log("cú pháp: <hostname|*> <lệnh>")
                continue
            req = pb.CommandRequest(id=f"s{next(counter)}", command=command)
            sent = registry.send(host, req)
            log(f"[cmd] id={req.id} -> {', '.join(sent)}: {command}" if sent else
                f"[cmd] không có agent '{host}'. Đang kết nối: {registry.hosts()}")


def _raise_interrupt(*_):
    raise KeyboardInterrupt


def main():
    signal.signal(signal.SIGTERM, _raise_interrupt)
    ap = argparse.ArgumentParser(description="Lab 4 gRPC server / Kafka broker")
    ap.add_argument("--port", type=int, default=50051)
    ap.add_argument("--kafka", default="kafka-0:9092,kafka-1:9092", help="bootstrap servers")
    ap.add_argument("--data-topic", default="monitor-data")
    ap.add_argument("--cmd-topic", default="monitor-cmd")
    ap.add_argument("--result-topic", default="monitor-result")
    ap.add_argument("--cmd-max-age", type=float, default=60,
                    help="bỏ lệnh trong Kafka cũ hơn N giây (0 = không bỏ)")
    ap.add_argument("--quiet", action="store_true", help="không in mỗi batch dữ liệu")
    args = ap.parse_args()

    registry = AgentRegistry()
    kafka = KafkaBridge(args)
    stop = threading.Event()
    threading.Thread(target=command_consumer, args=(args, registry, kafka, stop), daemon=True).start()

    server = grpc.server(futures.ThreadPoolExecutor(max_workers=32), options=SERVER_OPTIONS)
    pb_grpc.add_MonitorServicer_to_server(MonitorServicer(registry, kafka, args), server)
    if server.add_insecure_port(f"0.0.0.0:{args.port}") == 0:
        raise SystemExit(f"Không mở được cổng {args.port} (đang có tiến trình khác dùng?)")
    server.start()
    log(f"gRPC server listening on 0.0.0.0:{args.port}, kafka={args.kafka}")
    try:
        console(registry)
    except KeyboardInterrupt:
        pass
    log("stopping server")
    stop.set()
    server.stop(1)
    kafka.close()


if __name__ == "__main__":
    main()
