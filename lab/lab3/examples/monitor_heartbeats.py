# Ví dụ 3 của PDF (trang 3): server theo dõi heartbeat của mọi node.
# Sửa duy nhất: `while True: pass` (chiếm 100% CPU) -> time.sleep(1).
#   ETCD_HOST=<IP_MASTER> ETCD_PORT=32379 python examples/monitor_heartbeats.py
import os
import time
import etcd3  # version 0.12.0

etcd = etcd3.client(host=os.environ.get("ETCD_HOST", "etcd-0"), port=int(os.environ.get("ETCD_PORT", 2379)))
KEY_PREFIX = "/monitor/heartbeat/"


def on_heartbeat_event(watch_response):
    for event in watch_response.events:
        node_id = event.key.decode('utf-8').split('/')[-1]

        if isinstance(event, etcd3.events.PutEvent):
            value = event.value.decode('utf-8')
            print(f"[+] Node {node_id} alive -> {value}")
        elif isinstance(event, etcd3.events.DeleteEvent):
            print(f"[-] Node {node_id} dead (key removed)")


def monitor_heartbeats():
    watch_id = etcd.add_watch_prefix_callback(KEY_PREFIX, on_heartbeat_event)
    try:
        while True:
            time.sleep(1)  # doing main function
    except KeyboardInterrupt:
        print("Stopping watcher...")
        etcd.cancel_watch(watch_id)


if __name__ == "__main__":
    monitor_heartbeats()
