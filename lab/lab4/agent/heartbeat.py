"""Heartbeat qua etcd: key /monitor/heartbeat/<HOSTNAME> gắn lease có TTL.

Agent còn sống -> refresh lease mỗi TTL/2 -> key còn.
Agent chết (kill -9, mất mạng) -> không ai refresh -> sau TTL giây etcd tự xóa key
-> server nhận DeleteEvent -> báo node dead.
Agent tắt bình thường -> revoke lease -> key bị xóa ngay.
"""
import json
import threading
import time

HEARTBEAT_PREFIX = "/monitor/heartbeat/"


class Heartbeat:
    def __init__(self, etcd, hostname, ttl=6, info=None, log=print):
        self.etcd = etcd
        self.key = HEARTBEAT_PREFIX + hostname
        self.ttl = int(ttl)
        self.info = info or (lambda: {})      # hàm trả thêm thông tin, ví dụ interval đang dùng
        self.log = log
        self.lease = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self._thread.start()

    def _run(self):
        failing = False
        while not self._stop.is_set():
            try:
                if self.lease is None:
                    self.lease = self.etcd.lease(self.ttl)
                    self.log(f"[heartbeat] lease {self.lease.id} TTL={self.ttl}s, key={self.key}")
                data = json.dumps({"status": "alive", "ts": time.time(), **self.info()})
                self.etcd.put(self.key, data, lease=self.lease)
                self.lease.refresh()
                if failing:
                    self.log("[heartbeat] đã nối lại etcd")
                failing = False
            except Exception as exc:
                # Mất etcd lâu hơn TTL thì lease đã hết hạn -> tạo lease mới ở vòng sau.
                if not failing:
                    self.log(f"[heartbeat] lỗi: {type(exc).__name__}: {exc}")
                failing = True
                self.lease = None
            self._stop.wait(self.ttl / 2)

    def stop(self):
        self._stop.set()
        if self.lease is not None:
            try:
                self.lease.revoke()       # xóa key ngay để server báo dead tức thì
                self.log("[heartbeat] lease revoked")
            except Exception:
                pass
