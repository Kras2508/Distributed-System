"""Làm tròn giá trị. Đặt TRƯỚC DedupPlugin thì lọc trùng được nhiều hơn.
Cấu hình: digits (mặc định 1)."""
from base import BasePlugin


class RoundPlugin(BasePlugin):
    def initialize(self, config=None):
        self.digits = int((config or {}).get("digits", 1))
        print(f"[RoundPlugin] initialized (digits={self.digits})")

    def run(self, records=None):
        return [dict(r, value=round(r["value"], self.digits)) for r in records or []]

    def finalize(self):
        print("[RoundPlugin] finalized")
