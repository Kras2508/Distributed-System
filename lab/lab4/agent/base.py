"""Lớp cơ sở của mọi plugin (theo PDF Lab 4: initialize / run / finalize).

Trong agent, plugin đứng giữa Collect Module và RPC Module:
    records = collect(...)
    for plugin in plugins: records = plugin.run(records)
    gửi records qua gRPC

`records` là list các dict {"time", "hostname", "metric", "value"}.
run() trả về list mới (có thể rỗng = không gửi gì), hoặc None = giữ nguyên.
"""
from abc import ABC, abstractmethod


class BasePlugin(ABC):
    @abstractmethod
    def initialize(self, config=None):   # config: dict riêng của plugin, có mặc định
        pass

    @abstractmethod
    def run(self, records=None):
        pass

    @abstractmethod
    def finalize(self):
        pass
