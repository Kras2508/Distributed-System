"""Plugin Module của agent.

Dựa trên PluginManager của PDF Lab 4 (importlib + "<module>.<Class>"), thêm:
- sync(): đồng bộ với danh sách plugin mới trong etcd lúc đang chạy:
  plugin bị bỏ -> finalize(), plugin mới -> nạp + initialize(), plugin giữ nguyên -> giữ đối tượng.
- Lock: thread watch etcd gọi sync() trong khi thread metric gọi run() -> không bao giờ
  finalize() một plugin đang run().
- An toàn: chỉ nạp module trong package "plugin.", class phải kế thừa BasePlugin.
- Plugin lỗi (tên sai, lỗi trong run) bị bỏ qua, agent vẫn chạy.
"""
import importlib
import sys
import threading

from base import BasePlugin

ALLOWED_PREFIX = "plugin."


class PluginManager:
    def __init__(self, log=print):
        self.log = log
        self._lock = threading.Lock()
        self._plugins = []          # [(tên, đối tượng, config)] theo thứ tự chạy

    def names(self):
        with self._lock:
            return [n for n, _, _ in self._plugins]

    def _resolve_class(self, cls_path):
        if not cls_path.startswith(ALLOWED_PREFIX):
            raise ValueError(f"chỉ được nạp plugin trong '{ALLOWED_PREFIX}*'")
        module_name, _, class_name = cls_path.rpartition(".")
        importlib.invalidate_caches()        # thấy được file plugin vừa thêm khi agent đang chạy
        if module_name in sys.modules:
            # Nạp lại để lấy code mới nếu file plugin vừa được sửa (khi plugin được thêm lại).
            module = importlib.reload(sys.modules[module_name])
        else:
            module = importlib.import_module(module_name)
        cls = getattr(module, class_name, None)
        if not (isinstance(cls, type) and issubclass(cls, BasePlugin)):
            raise TypeError(f"{cls_path} không phải lớp con của BasePlugin")
        return cls

    def _load(self, cls_path, config):
        try:
            plugin = self._resolve_class(cls_path)()
            plugin.initialize(config)
            self.log(f"[plugin] loaded {cls_path}")
            return plugin
        except Exception as exc:
            self.log(f"[plugin] KHÔNG nạp được {cls_path}: {type(exc).__name__}: {exc}")
            return None

    def _finalize(self, name, plugin):
        try:
            plugin.finalize()
        except Exception as exc:
            self.log(f"[plugin] {name}.finalize() lỗi: {exc}")
        self.log(f"[plugin] unloaded {name}")

    def sync(self, names, plugin_config=None):
        plugin_config = plugin_config or {}
        with self._lock:
            current = {n: (p, c) for n, p, c in self._plugins}
            new_list = []
            for name in dict.fromkeys(names):          # bỏ trùng, giữ thứ tự
                cfg = plugin_config.get(name)
                if name in current and current[name][1] == cfg:
                    new_list.append((name, current.pop(name)[0], cfg))   # giữ nguyên trạng thái
                    continue
                if name in current:                     # đổi cấu hình riêng -> khởi tạo lại
                    self._finalize(name, current.pop(name)[0])
                plugin = self._load(name, cfg)
                if plugin is not None:
                    new_list.append((name, plugin, cfg))
            for name, (plugin, _) in current.items():   # bị bỏ khỏi cấu hình
                self._finalize(name, plugin)
            self._plugins = new_list
        self.log(f"[plugin] active: {[n for n, _, _ in new_list] or '(none)'}")

    def run(self, records):
        with self._lock:
            for name, plugin, _ in self._plugins:
                try:
                    out = plugin.run(records)
                    if out is not None:
                        records = list(out)
                except Exception as exc:
                    self.log(f"[plugin] {name}.run() lỗi, bỏ qua plugin này: {exc}")
        return records

    def finalize_all(self):
        with self._lock:
            for name, plugin, _ in self._plugins:
                self._finalize(name, plugin)
            self._plugins = []
