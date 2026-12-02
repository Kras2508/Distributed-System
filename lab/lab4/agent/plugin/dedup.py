"""Không gửi lại metric nếu giá trị giống lần gửi trước (ví dụ điển hình trong PDF Lab 4),
để tiết kiệm băng thông.

Cấu hình (đều có mặc định):
    tolerance: chênh lệch tối đa vẫn coi là "giống" (mặc định 0 = phải bằng hệt)
    max_skip:  dù giống, cứ bỏ quá N lần liên tiếp thì vẫn gửi 1 lần (0 = không bao giờ ép gửi)
"""
from base import BasePlugin


class DedupPlugin(BasePlugin):
    def initialize(self, config=None):
        config = config or {}
        self.tolerance = float(config.get("tolerance", 0.0))
        self.max_skip = int(config.get("max_skip", 0))
        self.last = {}        # metric -> giá trị đã gửi gần nhất
        self.skipped = {}     # metric -> số lần bỏ liên tiếp
        self.total = self.dropped = 0
        print(f"[DedupPlugin] initialized (tolerance={self.tolerance}, max_skip={self.max_skip})")

    def run(self, records=None):
        out = []
        for r in records or []:
            self.total += 1
            name, value = r["metric"], r["value"]
            same = name in self.last and abs(value - self.last[name]) <= self.tolerance
            forced = self.max_skip and self.skipped.get(name, 0) >= self.max_skip
            if same and not forced:
                self.skipped[name] = self.skipped.get(name, 0) + 1
                self.dropped += 1
                continue
            self.last[name] = value
            self.skipped[name] = 0
            out.append(r)
        if len(out) < len(records or []):
            print(f"[DedupPlugin] bỏ {len(records) - len(out)}/{len(records)} bản ghi trùng "
                  f"(tổng đã bỏ {self.dropped}/{self.total})")
        return out

    def finalize(self):
        pct = 100.0 * self.dropped / self.total if self.total else 0
        print(f"[DedupPlugin] finalized: đã bỏ {self.dropped}/{self.total} bản ghi ({pct:.0f}%)")
