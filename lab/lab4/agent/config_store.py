"""Cấu hình của agent (Lab 3 + trường "plugins" của Lab 4), đọc từ etcd và cập nhật real-time.

Luồng (PDF Lab 3):
    1. Khởi động: get /monitor/config/<HOSTNAME>; chưa có thì dùng mặc định.
    2. add_watch_callback: mỗi PutEvent -> parse JSON -> thay cấu hình.
    3. Thread metric/heartbeat đọc cấu hình bằng get() -> có read lock.
       Callback watch (chạy ở thread của etcd3) ghi -> có write lock.

Tương thích ngược: JSON đúng mẫu PDF luôn chạy được. Thiếu trường -> mặc định,
trường lạ -> giữ nguyên nhưng không dùng, JSON sai / interval sai -> giữ cấu hình cũ.
"""
import copy
import json
import threading
import time

import etcd3

from collect import METRIC_NAMES
from rwlock import RWLock

DEFAULT_CONFIG = {"interval": 5, "metrics": list(METRIC_NAMES), "plugins": [], "plugin_config": {}}

_ALIASES = {n.replace(" ", "_"): n for n in METRIC_NAMES}   # disk_read -> disk read


def normalize(raw, defaults=DEFAULT_CONFIG):
    """dict thô -> cấu hình hợp lệ. Ném ValueError nếu không chấp nhận được."""
    if not isinstance(raw, dict):
        raise ValueError("config phải là JSON object")
    cfg = copy.deepcopy(defaults)
    cfg.update({k: v for k, v in raw.items()
                if k not in ("interval", "metrics", "plugins", "plugin_config")})  # trường lạ

    if "interval" in raw:
        iv = raw["interval"]
        if isinstance(iv, bool) or not isinstance(iv, (int, float)) or iv <= 0:
            raise ValueError(f"interval không hợp lệ: {iv!r}")
        cfg["interval"] = iv

    if "metrics" in raw:
        if not isinstance(raw["metrics"], list):
            raise ValueError("metrics phải là list")
        names = []
        for m in raw["metrics"]:
            name = _ALIASES.get(str(m).strip().lower(), str(m).strip().lower())
            if name in METRIC_NAMES and name not in names:
                names.append(name)
            else:
                print(f"[config] bỏ qua metric lạ: {m!r}")
        cfg["metrics"] = names

    # Lab 4: "plugins": ["<PLUGIN_MODULE>.<PLUGIN_CLASS>", ...]  (thiếu = không có plugin)
    if "plugins" in raw:
        plugins = raw["plugins"]
        if not isinstance(plugins, list) or not all(isinstance(p, str) for p in plugins):
            raise ValueError("plugins phải là list các chuỗi")
        cfg["plugins"] = [p.strip() for p in plugins if p.strip()]
    # Tùy chọn: cấu hình riêng cho từng plugin, {"plugin.x.X": {...}}
    if "plugin_config" in raw:
        if not isinstance(raw["plugin_config"], dict):
            raise ValueError("plugin_config phải là object")
        cfg["plugin_config"] = raw["plugin_config"]
    return cfg


class ConfigStore:
    def __init__(self, etcd, key, defaults=DEFAULT_CONFIG, normalizer=normalize, log=print):
        self.etcd = etcd
        self.key = key
        self.defaults = defaults
        self.normalizer = normalizer
        self.log = log
        self._lock = RWLock()
        self._config = normalizer({}, defaults)
        self._changed = threading.Event()
        self._listeners = []
        self._watch_id = None

    # ---------------------------------------------------------- đọc / ghi
    def get(self):
        """Bản sao cấu hình hiện tại (read lock, nhả ngay sau khi chép)."""
        with self._lock.read():
            return copy.deepcopy(self._config)

    def _set(self, cfg, source):
        with self._lock.write():
            old, self._config = self._config, cfg
        self.log(f"[config] {source}: {json.dumps(cfg, ensure_ascii=False)}")
        self._changed.set()
        for fn in self._listeners:
            try:
                fn(old, cfg)
            except Exception as exc:
                self.log(f"[config] listener lỗi: {exc}")

    def on_change(self, fn):
        """fn(old_cfg, new_cfg) được gọi sau mỗi lần cấu hình đổi."""
        self._listeners.append(fn)

    def wait(self, timeout):
        """Ngủ tối đa `timeout` giây, thức dậy sớm nếu cấu hình đổi. True nếu bị đánh thức."""
        fired = self._changed.wait(timeout)
        self._changed.clear()
        return fired

    # ---------------------------------------------------------- etcd
    def _apply_raw(self, raw, source):
        try:
            cfg = self.normalizer(json.loads(raw), self.defaults)
        except (ValueError, TypeError) as exc:   # json.JSONDecodeError là ValueError
            self.log(f"[config] {source}: cấu hình không hợp lệ ({exc}), giữ cấu hình cũ")
            return
        self._set(cfg, source)

    def start(self):
        value, _ = self.etcd.get(self.key)
        if value:
            self._apply_raw(value, "loaded from etcd")
        else:
            self._set(self.normalizer({}, self.defaults), f"{self.key} chưa có, dùng mặc định")
        self._changed.clear()        # lần nạp đầu không tính là "đổi cấu hình"
        self._watch_id = self.etcd.add_watch_callback(self.key, self._on_watch)

    def _on_watch(self, response):
        if isinstance(response, Exception):          # etcd3 báo lỗi watch theo cách này
            self.log(f"[config] watch lỗi: {response}")
            return
        for ev in response.events:
            if isinstance(ev, etcd3.events.PutEvent):
                self._apply_raw(ev.value, "updated (watch)")
            elif isinstance(ev, etcd3.events.DeleteEvent):
                self._set(self.normalizer({}, self.defaults), "key bị xóa, về mặc định")

    def stop(self):
        if self._watch_id is not None:
            try:
                self.etcd.cancel_watch(self._watch_id)
            except Exception:
                pass


def parse_endpoint(text, default_port=2379):
    host, _, port = text.rpartition(":") if ":" in text else (text, "", str(default_port))
    return host, int(port)


def connect_etcd(endpoint, log=print, retries=3):
    host, port = parse_endpoint(endpoint)
    client = etcd3.client(host=host, port=port, timeout=5)
    for i in range(retries):
        try:
            client.status()
            return client
        except Exception as exc:
            log(f"[etcd] không kết nối được {host}:{port} ({type(exc).__name__}), thử lại...")
            time.sleep(2)
    raise SystemExit(f"Không kết nối được etcd ở {host}:{port}. Kiểm tra: nc -zv {host} {port}")
