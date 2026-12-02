# file: main.py  (ví dụ của PDF Lab 4, trang 2).  Chạy: cd plugin_demo && python main.py
import importlib


class PluginManager:
    def __init__(self, config):
        self.config = config
        self.plugins = []

    def load_plugins(self):
        for cls_path in self.config["plugins"]:
            plugin_cls = self._resolve_class(cls_path)
            if plugin_cls:
                plugin = plugin_cls()  # create an instance of this plugin
                plugin.initialize()  # initialize plugin (add additional config if need)
                self.plugins.append(plugin)

    def _resolve_class(self, cls_path):
        # load a plugin instance by resolving its module and class name
        module_name, class_name = cls_path.rsplit(".", 1)
        module = importlib.import_module(module_name)

        return getattr(module, class_name, None)


# config should be dynamically updated
CONFIG = {"plugins": ["plugin.hello.HelloPlugin"]}


def main():
    manager = PluginManager(CONFIG)
    manager.load_plugins()

    # main execution region
    # normally it should contain a while True loop
    for _ in range(3):
        for plugin in manager.plugins:
            plugin.run()

    # finalize after complete
    for plugin in manager.plugins:
        plugin.finalize()


if __name__ == "__main__":
    main()
