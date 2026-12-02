"""Cảnh báo khi metric vượt ngưỡng: in ra agent và thêm bản ghi "alert <metric>"
để cảnh báo đi theo dữ liệu tới gRPC server -> Kafka -> analysis app.
Cấu hình: {"<metric>": ngưỡng}, mặc định {"cpu": 80, "memory": 90}."""
from base import BasePlugin


class ThresholdPlugin(BasePlugin):
    def initialize(self, config=None):
        self.limits = dict(config) if config else {"cpu": 80, "memory": 90}
        self.alerts = 0
        print(f"[ThresholdPlugin] initialized (limits={self.limits})")

    def run(self, records=None):
        out = list(records or [])
        for r in records or []:
            limit = self.limits.get(r["metric"])
            if limit is not None and r["value"] > limit:
                self.alerts += 1
                print(f"[ThresholdPlugin] ALERT {r['metric']}={r['value']} > {limit}")
                out.append(dict(r, metric=f"alert {r['metric']}"))
        return out

    def finalize(self):
        print(f"[ThresholdPlugin] finalized: {self.alerts} cảnh báo")
