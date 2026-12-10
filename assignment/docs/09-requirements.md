# 09. Yêu cầu và ma trận truy vết

> Các mục đánh dấu ✱ lấy nguyên từ thiết kế v2.

Ưu tiên MoSCoW. Cột **Owner**: QB = Qbao, KR = Kras.

## 9.1 Yêu cầu chức năng

### M1 Transport & RPC — QB

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M1-01 | TCP giữa node, framing length-prefix 4 byte, tự nối lại | Must | P1 |
| FR-M1-02 ✱ | Envelope có term (thay epoch), lamport, senderId, requestId | Must | P4, P7 |
| FR-M1-03 | Stub/skeleton cho Election, Replication, Forward; RPC có timeout | Must | P2 |
| FR-M1-04 | Heartbeat mỗi 300 ms: AppendEntries rỗng có reply (check-quorum và commit cần reply) | Must | P2 |
| FR-M1-05 ✱ | Không có registry riêng; mọi node trả lời WhoIsGM; danh sách node từ cấu hình | Must | P1 |
| FR-M1-06 ✱ | Mọi node publish sự kiện đã commit cho client của mình, kèm offset | Must | P1 |
| FR-M1-07 | RPC Forward có retry; reply ghép theo requestId | Must | P7 |
| FR-M1-08 ✱ | Node cửa ngõ chuyển lệnh ghi tới GM. Khi chưa có GM (đang bầu cử), node giữ lệnh trong hàng đợi và thử lại mỗi 200 ms, tối đa 5 s, rồi trả `TIMEOUT`; client retry với cùng requestId nên không bị trùng | Must | P1, P7 |
| FR-M1-09 | InMemoryTransport cùng interface, hỗ trợ drop/delay/partition | Must | MNT |

### M2 Cluster & failure detection — QB

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M2-01 | Nạp `config/cluster.json`; quorum = ⌊N/2⌋ + 1 | Must | P2 |
| FR-M2-02 | Election timeout ngẫu nhiên 1,5–3 s, chọn lại mỗi lần reset | Must | P2 |
| FR-M2-03 | Theo dõi `alive/suspected` của từng peer (lần nghe cuối) cho `/status`; chỉ là nghi ngờ, không dùng cho safety | Should | P2 |

### M3 Leadership ✱ — QB

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M3-01 | Backup hết election timeout ngẫu nhiên thì thành Candidate, tăng term, gửi RequestVote | Must | P2, P3 |
| FR-M3-02 | Mỗi node bỏ tối đa 1 phiếu mỗi term; term và votedFor được fsync trước khi trả lời | Must | P4 |
| FR-M3-03 | Chỉ bỏ phiếu cho candidate có (lastLogTerm, lastLogOffset) ≥ của mình | Must | P5 |
| FR-M3-04 | Candidate thành GM khi có ≥ ⌊N/2⌋ + 1 phiếu trong cùng term | Must | P3, P4 |
| FR-M3-05 | Chỉ `RequestVote`/`AppendEntries`/`StatsPrepare`/`StatsDecision` có term nhỏ hơn bị từ chối (reply mang term hiện tại ở `Envelope.term`; Stats* thì bỏ, không reply); `Forward`/`WhoIsGM` không bị từ chối theo term (ADR-18). Thấy term lớn hơn ở bất kỳ message nào (kể cả reply) thì lưu term mới và về Backup | Must | P4 |
| FR-M3-06 | GM mới commit một entry NoOp của term mình trước khi phục vụ client | Must | P5 |
| FR-M3-07 | GM không nghe được đa số trong một election timeout thì tự hạ cấp; phía thiểu số trả "đang chờ" | Must | P4 |

### M4 Replication & Recovery ✱ — QB

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M4-01 | Mọi action hợp lệ là một entry append-only với (term, offset) | Must | P5 |
| FR-M4-02 | AppendEntries mang (prevTerm, prevOffset); backup kiểm tra khớp và cắt đuôi xung đột | Must | P4, P5 |
| FR-M4-03 | Entry chỉ commit khi nằm trên đa số và thuộc term hiện tại; ACK client sau commit | Must | P5, P7 |
| FR-M4-04 | Backup thiếu entry được GM gửi bù bằng cách lùi nextOffset | Must | P5 |
| FR-M4-05 | Snapshot cuối mỗi pha, ghi nguyên tử | Should | P5 |
| FR-M4-06 | Khôi phục = nạp snapshot + replay log | Must | P5 |
| FR-M4-07 | Bảng requestId được dựng từ log nên sống sót khi đổi GM | Must | P7 |
| FR-M4-08 | Log, term, votedFor được fsync trước mọi phản hồi phụ thuộc vào chúng | Must | P4, P5 |

### M5 Thứ tự & đồng hồ logic ✱ — KR

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M5-01 | Thứ tự xử lý = offset do GM gán | Must | P6 |
| FR-M5-02 | Request mang clientSeq tăng dần; bỏ request có seq ≤ seq đã commit của client đó (trừ khi cùng requestId: trả kết quả cũ) | Must | P7 |
| FR-M5-03 | Mỗi node duy trì Lamport clock trên message giữa node và ghi nó vào mọi dòng log sự kiện | Must | P6, quan sát |
| FR-M5-04 | Công cụ gộp log 5 node theo (lamport, nodeId) cho demo | Should | quan sát |
| FR-M5-05 | Vector clock trên message giữa node; công cụ debug chỉ ra Past(e) | Could | quan sát |

### M6 Kết quả đêm ✱ — KR

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M6-01 | GM đóng pha đêm khi đủ hành động hoặc hết deadline; việc đóng pha là entry PhaseClosed | Must | P8 |
| FR-M6-02 | Kết quả đêm là một entry NightResolved, chỉ apply sau khi commit | Must | P8 |
| FR-M6-03 | Hàm tính kết quả tất định, chỉ đọc các entry trước PhaseClosed | Must | P8 |
| FR-M6-04 | GM mới thấy PhaseClosed thiếu NightResolved thì tính lại và commit | Must | P8 |
| FR-M6-05 | 2PC giữa cụm game và Stats service khi kết thúc ván, quyết định lưu trong log | Could | — |

### M7 Luật game — KR

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M7-01 | Lobby: 5–10 người tham gia; người đầu là chủ phòng | Must | — |
| FR-M7-02 | Chia vai tất định từ `seed` trong `GameStarted` | Must | P5, A7 |
| FR-M7-03 | `apply(state, entry)` thuần, tất định; có `hash(state)` | Must | A7, CON-04 |
| FR-M7-04 ✱ | Game chạy theo máy trạng thái Lobby → Night → Day → Vote → (Night …) → End. Mọi kiểm tra luật (đúng pha, đúng vai, còn sống, đúng người) nằm trong `apply` tất định; entry vi phạm vẫn nằm trong log nhưng apply ra `Rejected(reason)` và được đánh dấu đã xử lý | Must | P5, P8 |
| FR-M7-05 | Ngày: người còn sống bỏ phiếu; phiếu sau thay phiếu trước | Must | P9 |
| FR-M7-06 | Barrier ngày giống đêm: `PhaseClosed{all|timeout}` | Must | P8, P9 |
| FR-M7-07 | Kiểm phiếu tất định thành một entry `VoteTallied`; hoà → không ai bị treo | Must | P9 |
| FR-M7-08 | Kiểm tra điều kiện thắng sau mỗi `NightResolved`/`VoteTallied`; `GameEnded` | Must | P9 |

### M8 Client & gateway — KR

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M8-01 | Gateway Socket.IO; join cấp `playerId` + token 128 bit, log chỉ giữ hash | Must | SEC |
| FR-M8-02 | Client sinh requestId duy nhất, retry request chưa ACK với cùng requestId | Must | P7 |
| FR-M8-03 ✱ | Client chỉ đổi node khi node cửa ngõ mất kết nối; gửi lại request chưa ACK với requestId cũ | Must | P1, P7 |
| FR-M8-04 ✱ | Resume bằng (playerId, token, lastOffset) | Must | P1, SEC |
| FR-M8-05 ✱ | Báo "thành công" chỉ khi node cửa ngõ đã apply tới offset của ACK | Should | Ch10 |
| FR-M8-06 | Pub/sub theo topic `game`, `player:<id>`, `wolves`; kiểm token khi subscribe | Must | SEC |
| FR-M8-07 | Client CLI: lệnh join/start/kill/protect/inspect/vote/state, in sự kiện | Must | — |

### M9 Vận hành & demo — KR

| ID | Yêu cầu | Ưu tiên | Problem |
|---|---|---|---|
| FR-M9-01 | HTTP `/status` mỗi node | Must | OBS |
| FR-M9-02 | Tiêm lỗi kill / pause / drop / delay / partition / heal | Must | demo |
| FR-M9-03 | Admin CLI gọi được cả cụm (`status` in bảng 5 node) | Must | demo |
| FR-M9-04 | Docker Compose 5 node + volume dữ liệu | Must | demo |
| FR-M9-05 | Script đo NFR (failover time, bầu thừa, hash) xuất CSV | Should | NFR |

## 9.2 Yêu cầu phi chức năng

| ID | Yêu cầu | Cách kiểm chứng | Owner |
|---|---|---|---|
| NFR-FT-01 | Ván tiếp tục khi ≤ 2 node chết bất kỳ (kể cả GM) | Kill 2 node trong lúc chơi; ván chạy tới `GameEnded` | QB |
| NFR-FT-02 | Node khởi động lại bắt kịp cụm, hash khớp | Kịch bản 7.9 | QB |
| NFR-AV-01 ✱ | GM mới ACK request đầu tiên ≤ 5 s sau khi GM cũ chết | Kill GM 10 lần, đo p95 | QB |
| NFR-AV-02 ✱ | 0 lần bầu cử thừa khi trễ mạng ≤ 500 ms | Tiêm trễ 500 ms trong 5 phút, đếm term tăng | QB |
| NFR-CON-01 | Không mất hành động đã ACK | Chaos test: so danh sách ACK client với log | QB |
| NFR-CON-02 | Không có hành động bị áp dụng hai lần | Retry ngẫu nhiên 30%; đếm entry trùng requestId = 0 | KR |
| NFR-CON-03 ✱ | Mỗi term tối đa một GM; phía thiểu số không commit gì | Chia mạng 3–2 và 2–3; test 7.7 | QB |
| NFR-CON-04 ✱ | Mọi node cùng stateHash tại cùng commitOffset | So hash sau mỗi pha, kể cả sau 7.6 | KR |
| NFR-CON-05 ✱ | Không có trạng thái "vừa chết vừa được cứu" | Kill GM ngay sau PhaseClosed, trước NightResolved | KR |
| NFR-PERF-01 | p95 thời gian lệnh → ACK ≤ 200 ms khi không lỗi, 10 client | Bắn 10 client × 100 lệnh | KR |
| NFR-SEC-01 ✱ | Client chỉ nhận vai mình; topic riêng cần token | Resume với playerId người khác không có token → từ chối | KR |
| NFR-OBS-01 | Mọi dòng log có (lamport, nodeId, term); gộp được thành 1 dòng thời gian | Chạy công cụ gộp trên log demo | KR |
| NFR-TR-01 | Failover trong suốt với client: không cần đổi node khi GM chết | Client nối node 2, kill GM, client không reconnect | KR |
| NFR-MNT-01 ✱ | Unit test M3, M4, M6 trên InMemoryTransport có drop/delay/partition | `npm test` xanh | QB+KR |
| NFR-PORT-01 | Chạy cụm bằng một lệnh `docker compose up` | Máy sạch | KR |

## 9.3 Ma trận truy vết

| Problem | Kỹ thuật | FR | NFR | Chương |
|---|---|---|---|---|
| P1 SPOF | Replicated log, tự bầu GM, node cửa ngõ | M1-05, M1-06, M1-08, M4-02, M8-03 | FT-01, AV-01, TR-01 | Ch1, Ch9, Ch10 |
| P2 Crash hay chậm | Heartbeat (AppendEntries rỗng, có reply), election timeout ngẫu nhiên | M1-04, M2-01–03, M3-01 | AV-02 | Ch2, Ch9 |
| P3 Chọn GM | Bầu theo term, vote-once, quorum phiếu | M3-01–04 | AV-01 | Ch8, Ch9 |
| P4 Split-brain | Term làm fencing, quorum commit, check-quorum, CP | M3-02, M3-05, M3-07, M4-02 | CON-03 | Ch9 |
| P5 Mất trạng thái | Log matching, commit theo term, NoOp, snapshot + replay | M3-03, M3-06, M4-01–08 | FT-02, CON-01, CON-04 | Ch4, Ch9, Ch10 |
| P6 Thứ tự | Total order theo offset; Lamport cho quan sát | M5-01, M5-03–05 | CON-04, OBS-01 | Ch4, Ch9 |
| P7 Mất/trùng | ACK + retry + requestId trong log + clientSeq | M1-07, M4-03, M4-07, M5-02, M8-02, M8-03 | CON-02 | Ch2, Ch10 |
| P8 Đêm nguyên tử | Barrier bằng entry, một entry kết quả, hàm tất định | M6-01–04, M7-06 | CON-05 | Ch6, Ch9, Ch11 |
| P9 Treo cổ thống nhất | Cùng quorum log | M7-07, M7-08, M4-03 | CON-03, CON-04 | Ch9 |
| (Could) 2PC | 2PC với Stats service, coordinator nhân bản | M6-05 | — | Ch7 |

Không áp dụng trực tiếp: Ch5 (không có file chia sẻ), Ch12, Ch13. Ch3 Edge/Fog chỉ là mở rộng tuỳ chọn.
