#!/usr/bin/env bash
# Sinh code gRPC vào agent/ và server/. Chạy lại mỗi khi sửa proto/monitor.proto, trên MỌI máy.
set -e
cd "$(dirname "$0")"
for d in agent server; do
  python -m grpc_tools.protoc -I proto --python_out="$d" --grpc_python_out="$d" proto/monitor.proto
done
echo "OK: agent/monitor_pb2*.py, server/monitor_pb2*.py"
