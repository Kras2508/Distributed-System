# 10. Kế hoạch kiểm thử

Ba tầng: **unit** (hàm thuần, chạy < 1 s), **cluster-in-process** (5 node trên `InMemoryTransport`,
thời gian giả bằng `jest.useFakeTimers()` hoặc clock tiêm vào), **chaos / Docker** (5 container thật,
tiêm lỗi qua HTTP admin). Mỗi test ghi ID để dẫn chứng trong báo cáo.

## 10.1 Unit test

| ID | Module | Nội dung | Owner |
|---|---|---|---|
| UT-M1-01 | Codec | Encode/decode frame; nhiều frame trong một chunk; một frame bị cắt giữa hai chunk | QB |
| UT-M1-02 | RpcClient | Reply ghép đúng requestId; timeout trả lỗi; reply muộn bị bỏ | QB |
| UT-M1-03 | InMemoryNetwork | drop 100% không giao; partition chặn hai chiều; heal giao lại | QB |
| UT-M1-04 | TcpTransport | Hai transport thật trên cổng 0 (loopback) gửi 1 000 envelope không mất; peer khởi động lại → tự nối lại | QB |
| UT-M1-05 | FaultInjector | drop 100% chặn; `reachable` chặn node ngoài nhóm cả gửi lẫn nhận; `paused` chặn mọi thứ; `heal` mở lại | QB |
| UT-M3-01 | Vote | Từ chối term nhỏ hơn; từ chối khi đã bầu người khác cùng term; chấp nhận lại cùng candidate | QB |
| UT-M3-02 | Vote | So log: (term cao hơn) thắng (offset dài hơn); bằng nhau → chấp nhận | QB |
| UT-M3-03 | MetaStore | votedFor được fsync trước khi trả lời (mock fs, kiểm thứ tự gọi) | QB |
| UT-M3-04 | ElectionTimer + check-quorum | Timeout nằm trong [1 500, 3 000] ms (clock giả); GM không nghe đa số trong 1 timeout → hạ cấp, phát onRoleChanged | QB |
| UT-M4-01 | LogStore | append, termAt, truncateFrom, nạp lại từ file | QB |
| UT-M4-02 | Backup AE | prev không khớp → từ chối + conflictOffset; xung đột → cắt đuôi | QB |
| UT-M4-03 | Commit | Không commit entry term cũ chỉ bằng đếm (hình 8 bài báo Raft) | QB |
| UT-M4-04 | SnapshotStore | save/load giữ nguyên dữ liệu; hash sai → bỏ snapshot; file `.tmp` sót lại không được đọc | QB |
| UT-M4-05 | RaftActionLog + ForwardHandler | Backup → NotLeaderError; requestId đang chờ commit → không append lần hai; đã commit → trả kết quả từ lookupProcessed | QB |
| UT-M5-01 | Lamport | tick, onReceive = max + 1 | KR |
| UT-M5-02 | clientSeq | seq ≤ max → STALE; cùng requestId → kết quả cũ | KR |
| UT-M7-01 | RoleAssigner | Cùng seed + cùng danh sách → cùng vai; số Sói đúng theo số người | KR |
| UT-M7-02 | NightResolver | kill(A)+protect(A) → không ai chết; kill(A)+protect(B) → A chết; 2 Sói khác ý → entry cuối | KR |
| UT-M7-03 | NightResolver | Hoán vị thứ tự các NightAction → cùng kết quả (giao hoán) | KR |
| UT-M7-04 | VoteTallier | Đa số; hoà → null; không phiếu → null; phiếu ghi đè | KR |
| UT-M7-05 | WinChecker | Hết Sói → Dân; Sói ≥ còn lại → Sói | KR |
| UT-M7-06 | apply | Hành động sau PhaseClosed bị Rejected; NightResolved thứ hai cùng round bị bỏ qua | KR |
| UT-M7-07 | apply + hash | Replay cùng log hai lần → cùng hash; property test 1 000 log ngẫu nhiên | KR |
| UT-M8-01 | Publisher | Sự kiện `player:X` không tới Y; topic `game` không chứa vai người sống | KR |
| UT-M8-02 | CommandForwarder | GM ready → propose; backup → forward; NOT_LEADER/timeout → WhoIsGM rồi thử lại cùng requestId, hết 5 s → lỗi; chỉ ack khi lastApplied ≥ offset | KR |
| UT-M8-03 | TokenService + Resume | Token sai → từ chối; entry chỉ chứa sha256(token); trả bù đúng các sự kiện offset > lastOffset mà player được thấy. Gồm cả phần pending/gửi lại của client CLI (`test/unit/gateway/client-session.spec.ts`): ACK lỗi tạm thời giữ lệnh, resume gửi lại cùng requestId | KR |
| UT-M8-04 | FakeActionLog | Offset tăng liên tục; onCommitted đúng thứ tự, mỗi offset một lần; chế độ backup ném NotLeaderError như bản thật (LSP) | KR |
| UT-M6-01 | PhaseController | Đủ hành động → PhaseClosed{all}; hết deadline (fake timer) → PhaseClosed{timeout}; chưa ready → không propose gì | KR |
| UT-M6-02 | PhaseController phục hồi | onBecameLeader với 3 trạng thái dở (pha mở / PhaseClosed thiếu kết quả / có kết quả thiếu PhaseStarted) → propose đúng bước tiếp | KR |
| UT-M6-03 | 2PC coordinator (Could) | Mọi bên YES → COMMIT; một NO hoặc timeout → ABORT; coordinator restart đọc lại quyết định | KR |
| UT-M9-01 | AdminController | Mỗi endpoint docs/08 §8.3 gọi đúng method FaultInjectorPort; tham số sai → 400 | KR |
| UT-M9-02 | LogMerger + StatusTable | Gộp log sắp theo (lamport, nodeId); node không trả lời → dòng `down`, không làm hỏng bảng | QB |

## 10.2 Test cụm trong một tiến trình (InMemoryTransport)

| ID | Kịch bản | Khẳng định | Owner |
|---|---|---|---|
| CT-01 | Khởi động 5 node | Trong 5 s có đúng 1 GM; mọi node cùng term | QB |
| CT-02 | Kill GM | GM mới trong ≤ 5 s (thời gian giả); entry đã commit còn nguyên | QB |
| CT-03 | 7.7 Hai candidate cùng term | Không bao giờ 2 GM cùng term (kiểm sau mỗi tick) | QB |
| CT-04 | 7.6 Chia mạng 2–3 | Phía 2 không tăng commitOffset; sau heal mọi log bằng nhau | QB |
| CT-05 | Chia mạng 3–2 với GM ở phía 3 | GM giữ nguyên, phía 2 bầu mãi không thắng, sau heal không có term mới thắng sai | QB |
| CT-06 | Drop 30% ngẫu nhiên, 500 propose | Mọi log đã commit bằng nhau; không mất ACK | QB |
| CT-07 | Ván đầy đủ trên FakeActionLog | Ván chạy tới GameEnded | KR |
| CT-08 | Ván đầy đủ trên RaftActionLog + kill GM mỗi pha | Cùng kết quả với CT-07 (cùng seed, cùng hành động) | QB+KR |
| CT-09 | Kill GM sau PhaseClosed, trước NightResolved | Đúng một NightResolved commit; kết quả như không lỗi | KR |
| CT-10 | Retry cùng requestId qua 2 GM | Đúng một entry trong log | KR |
| CT-11 | 7.9 Khởi động lại một node từ đĩa (snapshot + replay) | lastApplied đuổi kịp, stateHash bằng các node khác, không apply lặp offset | QB |

**Bất biến kiểm sau mỗi bước** (helper `assertInvariants(cluster)`, Qbao viết):
1. Election safety: với mỗi term, ≤ 1 node từng là GM.
2. Log matching: hai log có cùng (term, offset) thì giống nhau tới đó.
3. State machine safety: với mọi k ≤ min(commitOffset), mọi node có cùng entry tại k.
4. Hash: mọi node có `lastApplied == k` thì cùng `stateHash`.

## 10.3 Chaos / Docker (đo NFR)

| ID | Kịch bản | Số liệu ghi | NFR |
|---|---|---|---|
| CH-01 | Kill GM 10 lần, mỗi lần đợi ổn định | Thời gian kill → ACK đầu tiên; p50/p95 | AV-01 |
| CH-02 | `delay 500` trên mọi node 5 phút | Số lần term tăng | AV-02 |
| CH-03 | Partition 2–3 rồi heal, so `/status` | stateHash 5 node | CON-03, CON-04 |
| CH-04 | 10 client × 100 lệnh, không lỗi | Latency p50/p95 | PERF-01 |
| CH-05 | Client retry 30% + kill GM giữa chừng | Số requestId trùng trong log | CON-02 |
| CH-06 | Kill 2 node bất kỳ giữa ván | Ván kết thúc | FT-01 |
| CH-07 | Restart node sau 50 entry | Thời gian bắt kịp, hash | FT-02 |

Kết quả ghi vào `report/measurements.csv` (cột: `time, test, seed, metric, value, pass`; `pass` để trống với số chỉ để tham khảo).
