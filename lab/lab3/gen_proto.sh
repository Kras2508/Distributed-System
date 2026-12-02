#!/usr/bin/env bash
# Sinh monitor_pb2.py và monitor_pb2_grpc.py. Chạy lại mỗi khi sửa monitor.proto, trên MỌI máy.
set -e
cd "$(dirname "$0")"
python -m grpc_tools.protoc -I . --python_out=. --grpc_python_out=. monitor.proto
echo "OK: monitor_pb2.py, monitor_pb2_grpc.py"
