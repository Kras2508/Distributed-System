# 03. Kiến trúc

Kiến trúc kết hợp ba kiểu của Ch1:
- **client–server có nhân bản**: client nói với một node; 5 node giữ cùng một log;
- **layered** bên trong mỗi node (5 tầng, Clean Architecture: tầng trên không biết chi tiết tầng dưới);
- **event-based (pub/sub)** từ node tới client: sự kiện đã commit được đẩy theo topic.

## 3.1 C4 mức 1: Context

```mermaid
flowchart TB
  player["👤 Người chơi<br/>(Client CLI)"]
  op["👤 Người vận hành<br/>(Admin CLI)"]
  wolf["WolfNet<br/>Cụm 5 node giữ ván Ma Sói,<br/>tự bầu GM khi lỗi"]
  stats["Stats service<br/>(Could) lưu kết quả ván"]
  player -- "WebSocket (Socket.IO)<br/>lệnh + sự kiện" --> wolf
  op -- "HTTP admin<br/>trạng thái, tiêm lỗi" --> wolf
  wolf -- "TCP RPC<br/>2PC PREPARE/COMMIT" --> stats
```

## 3.2 C4 mức 2: Container

```mermaid
flowchart LR
  subgraph clients["Client"]
    c1["Client CLI #1"]
    c2["Client CLI #2"]
    c3["Client CLI #n"]
    adm["Admin CLI"]
  end

  subgraph cluster["Cụm WolfNet (Docker Compose, mạng wolfnet)"]
    n1["node-1<br/>ws:3001 rpc:4001 admin:5001"]
    n2["node-2<br/>ws:3002 rpc:4002 admin:5002"]
    n3["node-3<br/>ws:3003 rpc:4003 admin:5003"]
    n4["node-4<br/>ws:3004 rpc:4004 admin:5004"]
    n5["node-5 (GM, term t)<br/>ws:3005 rpc:4005 admin:5005"]
    d1[("data/node-1")]
    d5[("data/node-5")]
  end

  st["stats-service<br/>rpc:4100 (Could)"]

  c1 -- ws --> n1
  c2 -- ws --> n2
  c3 -- ws --> n4
  adm -- http --> n1 & n2 & n3 & n4 & n5
  n5 <-->|"AppendEntries / RequestVote / Forward<br/>TCP length-prefix + JSON"| n1 & n2 & n3 & n4
  n1 --- d1
  n5 --- d5
  n5 -. 2PC .-> st
```

- Năm node chạy **cùng một image, cùng code**; chỉ khác `NODE_ID`. Ai là GM do M3 quyết định lúc chạy.
- Client nối cố định vào node cửa ngõ. Node cửa ngõ forward lệnh ghi tới GM và publish sự kiện đã commit.
- Mỗi node có thư mục dữ liệu riêng (volume): `log.jsonl`, `meta.json`, `snapshot.json`.

## 3.3 C4 mức 3: Component trong một node

```mermaid
flowchart TB
  subgraph node["Một node (giống hệt nhau trên cả 5 node)"]
    direction TB
    subgraph L5["Tầng 5: Interface"]
      gw["GameGateway (Socket.IO)<br/>M8"]
      admin["AdminController (HTTP)<br/>M9"]
    end
    subgraph L4["Tầng 4: Application / Game"]
      fwd["CommandForwarder<br/>M8"]
      pub["EventPublisher<br/>M8"]
      sm["GameStateMachine.apply()<br/>M7 (thuần, tất định)"]
      pc["PhaseController<br/>M6 (chỉ chạy trên GM)"]
      auth["TokenService<br/>M8"]
    end
    subgraph L3["Tầng 3: Replication"]
      port{{"ActionLogPort<br/>propose() / onCommitted()"}}
      rep["ReplicationService<br/>M4"]
      log["LogStore (log.jsonl)"]
      snap["SnapshotStore"]
    end
    subgraph L2["Tầng 2: Cluster"]
      cons["ConsensusModule<br/>role, term, votedFor M3"]
      fd["ElectionTimer / FailureDetector M2"]
      meta["MetaStore (meta.json)"]
      clk["LamportClock / VectorClock M5"]
    end
    subgraph L1["Tầng 1: Transport"]
      rpc["RpcServer / RpcClient<br/>stub + skeleton M1"]
      tcp["TcpTransport | InMemoryTransport"]
      fi["FaultInjector"]
    end
  end

  gw --> auth
  gw --> fwd
  fwd -- "Forward RPC tới GM" --> rpc
  fwd -- "nếu node là GM" --> port
  pc --> port
  port --> rep
  rep --> log
  rep --> snap
  rep --> cons
  rep -- "onCommitted(entry)" --> sm
  sm --> pub
  sm --> pc
  pub --> gw
  cons --> fd
  cons --> meta
  cons --> rpc
  rep --> rpc
  rpc --> clk
  rpc --> tcp
  tcp --> fi
  admin --> fi
  admin --> cons
```

**Quy tắc phụ thuộc:** `game/` không import gì từ `transport/`, `cluster/`, `replication/` ngoài
`ActionLogPort` và kiểu `LogEntry`. Nhờ vậy Kras viết và test luật game bằng một `FakeActionLog`
trong bộ nhớ khi lõi cụm chưa xong.

### Hai luồng dữ liệu

```mermaid
flowchart LR
  subgraph write["Luồng ghi (đi xuống)"]
    direction TB
    a1["Client"] --> a2["Gateway node cửa ngõ"] --> a3["Forward RPC"] --> a4["GM: validate, dedup"] --> a5["LogStore.append + fsync"] --> a6["AppendEntries tới 4 backup"] --> a7["Đa số ack → commit"]
  end
  subgraph read["Luồng sự kiện (đi lên)"]
    direction TB
    b1["commitOffset tới node cửa ngõ<br/>(AppendEntries / heartbeat)"] --> b2["apply(state, entry)"] --> b3["EventPublisher lọc theo quyền"] --> b4["Socket.IO emit kèm offset"] --> b5["Client bỏ offset đã nhận"]
  end
  write --> read
```

## 3.4 Triển khai

```mermaid
flowchart TB
  subgraph host["Máy demo (Linux, Docker)"]
    subgraph net["docker network: wolfnet (bridge)"]
      direction LR
      s1["container node-1<br/>NODE_ID=1"]
      s2["container node-2<br/>NODE_ID=2"]
      s3["container node-3<br/>NODE_ID=3"]
      s4["container node-4<br/>NODE_ID=4"]
      s5["container node-5<br/>NODE_ID=5"]
      sst["container stats (Could)"]
    end
    v["volumes: ./data/node-1..5"]
    cli["Terminal: client CLI x N, admin CLI"]
  end
  cli -- "localhost:3001..3005" --> net
  cli -- "localhost:5001..5005" --> net
  net --- v
```

| Thành phần | Cổng | Giao thức |
|---|---|---|
| Client ↔ node | `300x` | Socket.IO (WebSocket) |
| Node ↔ node | `400x` | TCP, frame `[uint32 BE length][JSON envelope]` |
| Admin ↔ node | `500x` | HTTP JSON (NestJS controller), **không** đi qua FaultInjector |
| GM ↔ Stats | `4100` | TCP RPC giống node ↔ node (Could) |

Tiêm lỗi làm ở tầng Transport của từng node (drop/delay/partition theo `senderId`) thay vì `iptables`,
để chạy được cả trong unit test (InMemoryTransport) lẫn Docker. `kill` = `process.exit(1)` hoặc `docker kill`.

## 3.5 Tham số thời gian

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| Heartbeat (AppendEntries rỗng) | 300 ms | GM gửi |
| Election timeout | ngẫu nhiên 1 500–3 000 ms, chọn lại mỗi lần | Backup |
| Check-quorum | 1 election timeout | GM tự hạ cấp nếu không nghe đa số |
| RPC timeout | 500 ms | RequestVote, AppendEntries |
| Forward retry | 200 ms × tối đa 25 lần (≈ 5 s) | Node cửa ngõ khi chưa có GM |
| Deadline pha | Đêm 30 s, ngày 60 s | Cấu hình được; demo có thể đặt 10/20 s |
