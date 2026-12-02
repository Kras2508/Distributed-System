# file: hello.py  (ví dụ của PDF Lab 4, trang 1)
from base import BasePlugin


class HelloPlugin(BasePlugin):
    def initialize(self):
        print("[HelloPlugin] initialized")

    def run(self):
        print("[HelloPlugin] running... Hello!")

    def finalize(self):
        print("[HelloPlugin] finalized")
