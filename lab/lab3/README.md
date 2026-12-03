# Lab 3 – Monitoring tool + etcd (heartbeat, cấu hình động)

```
agent ── heartbeat: /monitor/heartbeat/<HOSTNAME> (lease TTL) ──▶ etcd (Kubernetes)
agent ◀── watch /monitor/config/<HOSTNAME> (cấu hình real-time) ── etcd
agent ── metric + lệnh qua gRPC (như Lab 2) ──▶ server
server: gom metric (gRPC) + heartbeat (etcd watch) = bảng sức khỏe toàn hệ thống
```

## Thư mục

| File | Nội dung |
|---|---|
| `etcd.yaml` | Manifest etcd của PDF (StatefulSet, headless Service, local-path) |
| `etcd-nodeport.yaml` | Mở etcd ra ngoài cluster ở `<IP_MASTER>:32379` |
| `client.py` | Agent Lab 2 + heartbeat + cấu hình động |
| `server.py` | Server Lab 2 + bảng sức khỏe (`status`) + lệnh `config` ghi vào etcd |
| `heartbeat.py` | Lease TTL, refresh mỗi TTL/2, tạo lease mới khi mất etcd, revoke khi tắt |
| `config_store.py`, `rwlock.py` | Cấu hình từ etcd + watch, reader-writer lock, tương thích ngược |
| `configs/*.json` | Cấu hình mẫu (đúng định dạng PDF, thiếu trường, JSON sai, trường lạ) |
| `examples/` | 3 ví dụ của PDF (watch config, heartbeat, server theo dõi heartbeat) |

## Chạy (Python 3.10)

```bash
pip install -r requirements.txt && bash gen_proto.sh
kubectl apply -f etcd.yaml -f etcd-nodeport.yaml            # cần StorageClass local-path
kubectl exec -it etcd-0 -n etcd -- etcdctl member list -wtable

python server.py --etcd <IP_MASTER>:32379 [--quiet] [--table-interval 0]
python client.py --server <IP_SERVER>:50051 --etcd <IP_MASTER>:32379 [--ttl 10]
```
Lệnh trên terminal server: `status`, `config <host> <json>`, `config * <json>`, `config <host> delete`,
`list`, `<host> <lệnh>`, `quit`.

Định dạng cấu hình (tương thích ngược với PDF):
```json
{ "interval": 10, "metrics": ["cpu", "memory", "disk read", "disk write", "net in", "net out"] }
```
Thiếu trường → mặc định; trường lạ → bỏ qua; JSON sai → giữ cấu hình cũ.
