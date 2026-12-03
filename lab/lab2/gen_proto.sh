#!/usr/bin/env bash
# Sinh monitor_pb2.py và monitor_pb2_grpc.py. Chạy lại mỗi khi sửa monitor.proto, trên MỌI máy.
set -e
cd "$(dirname "$0")"
python -m grpc_tools.protoc -I . --python_out=. --grpc_python_out=. monitor.proto
python -m grpc_tools.protoc -I hello --python_out=hello --grpc_python_out=hello hello/hello.proto   # ví dụ PDF
echo "OK: monitor_pb2*.py, hello/hello_pb2*.py"
