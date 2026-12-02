# file: base.py  (ví dụ của PDF Lab 4, trang 1)
from abc import ABC, abstractmethod


class BasePlugin(ABC):
    @abstractmethod
    def initialize(self):  # can also pass additional configuration through parameters
        pass

    @abstractmethod
    def run(self):  # can also pass additional configuration through parameters
        pass

    @abstractmethod
    def finalize(self):  # can also pass additional configuration through parameters
        pass
