# Ví dụ của PDF Lab 4, chỉ thêm tham số để khớp với agent.
from base import BasePlugin


class HelloPlugin(BasePlugin):
    def initialize(self, config=None):
        print("[HelloPlugin] initialized")

    def run(self, records=None):
        print("[HelloPlugin] running... Hello!")
        return records          # không sửa dữ liệu

    def finalize(self):
        print("[HelloPlugin] finalized")
