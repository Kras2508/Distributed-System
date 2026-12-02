"""In mọi bản ghi đi qua, không sửa gì. Dễ thấy plugin được nạp / gỡ."""
from base import BasePlugin


class LoggerPlugin(BasePlugin):
    def initialize(self, config=None):
        self.count = 0
        print("[LoggerPlugin] initialized")

    def run(self, records=None):
        self.count += len(records or [])
        print(f"[LoggerPlugin] {len(records or [])} records: "
              + ", ".join(f"{r['metric']}={r['value']}" for r in records or []))
        return records

    def finalize(self):
        print(f"[LoggerPlugin] finalized: đã thấy {self.count} bản ghi")
