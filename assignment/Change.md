# Change.md: code khác mô tả (docs/tasks)

File này ghi những chỗ code **cố ý** làm khác (hoặc chi tiết hơn) mô tả trong `docs/` và `tasks/`.
Mỗi mục ghi: chỗ trong docs → code làm gì → vì sao → việc cần làm để sửa docs sau này.
Khi đã sửa docs theo mục nào, đánh dấu ☑ ở mục đó.

## Định dạng dữ liệu

| ☐ | Docs | Code | Lý do | Sửa docs |
|---|---|---|---|---|
| ☐ | docs/05 §5.4: canonical JSON đổi `Map` → mảng đã sắp xếp | `canonicalJson` bọc `{"__type":"Map","entries":[[k,v],…]}` (Set: `{"__type":"Set","values":[…]}`), key đã sắp xếp | Cần biết kiểu gốc để `decodeState` dựng lại đúng Map/Set khi khôi phục snapshot; mảng trơn thì không phân biệt được Map, Set hay mảng thật. Đã thống nhất với Qbao (giữ `__type`) | Sửa §5.4, thêm ví dụ |
| ☐ | `SnapshotData.state` mô tả chung là "state" | `state` là **chuỗi** canonical JSON; `stateHash = sha256(state)` | Hash được tính trên đúng chuỗi lưu xuống, core không cần biết kiểu GameState. Core bỏ được nhánh object và `hashState` trong CoreDeps | Sửa docs/05 và comment `hooks.port.ts` |
| ☐ | (chưa có) | `GameNode.attach` **từ chối khởi động** nếu snapshot có `state` không phải chuỗi hoặc hash không khớp | Bắt đầu từ state rỗng trong khi core chỉ replay sau `lastIncludedOffset` sẽ lệch state một cách im lặng | Thêm vào docs/05 phần snapshot |

## Luật chơi (apply)

| ☐ | Docs | Code | Lý do | Sửa docs |
|---|---|---|---|---|
| ☐ | ADR-08: GM sinh seed | Seed được sinh ở **node cửa ngõ** (`GameService.start`) **trước** khi ghi vào log, rồi nằm trong payload `GameStarted` | Apply vẫn tất định vì seed đã có trong entry. Node cửa ngõ có thể không phải GM, và gateway cũng không cần gọi riêng tới GM | Sửa ADR-08: "seed sinh trước khi append, nằm trong entry" |
| ☐ | Luật đêm | Thêm: Sói không giết Sói, Tiên tri không soi chính mình → `BAD_TARGET`; trùng `playerId` khi join → `BAD_TARGET` | Không có trong mô tả, nhưng nếu không chặn thì sinh ra trạng thái vô nghĩa | Thêm vào docs/06 bảng lỗi |
| ☐ | docs/06 | `PhaseStarted` sai thứ tự (không phải đêm 1, đêm kế hay ngày kế) bị **bỏ qua** (ignored), không reject | Có thể có entry trùng sau failover; bỏ qua thì idempotent | Ghi rõ trong docs/06 |
| ☐ | docs/06 | `GameStarted` giữ `phase = LOBBY`; pha chỉ đổi khi `PhaseStarted{NIGHT,1}` commit | Một entry làm đúng một việc; PhaseController là bên mở pha | Sửa sơ đồ trạng thái |
| ☐ | "đa số" khi kiểm phiếu | `VoteTallier` dùng **đa số tương đối** (plurality); hoà ở đỉnh → không ai bị treo | Đa số tuyệt đối rất hay không đạt trong ván 5–10 người | Ghi "plurality" ở docs/06 |

## Gateway / client

| ☐ | Docs | Code | Lý do | Sửa docs |
|---|---|---|---|---|
| ☐ | Ack lỗi | Thêm các lý do `TIMEOUT` (chưa apply kịp trong 5 s), `NO_RESULT` (đã apply nhưng không thấy kết quả theo requestId) và `JOIN_LOST` (xem dòng dưới) | Không bao giờ ack `ok:true` khi chưa chắc (review #32, #34) | Thêm vào bảng lỗi docs/08 |
| ☐ | Join retry | Cache join theo `requestId` chỉ nằm trong **một node**, chỉ giữ join đang chạy hoặc đã thành công (lỗi thì xoá để retry thật), tối đa 1000 mục. Nếu client đổi node khi join đang treo và GM dedup trả kết quả của lần thử trước, node mới trả `JOIN_LOST` thay vì một token không có trong log; client join lại với requestId mới. Lần thử trước có thể để lại một người chơi "ma" trong phòng chờ | playerId/token sinh ở node cửa ngõ; token thô không được vào log (ADR-06) nên node khác không trả lại được | Ghi giới hạn này ở docs/08 |
| ☐ | Room `game` | Socket vào room `game` **trước** khi gửi join | Để người join cũng nhận `PlayerJoined` của chính mình; room `game` là công khai | Ghi vào docs/08 §8.2 |
| ☐ | Resume sau khi node khởi động lại từ snapshot | History sự kiện của node chỉ có các sự kiện **sau** snapshot | Snapshot lưu state, không lưu sự kiện; client vẫn xem được trạng thái bằng lệnh `state` | Ghi vào docs/08 |
| ☐ | docs/10 không có ID test riêng cho client CLI | Test `scripts/client-session.ts` nằm ở `test/unit/gateway/client-session.spec.ts` với ID `UT-M8-03` | AT-L-05 chỉ cho test/unit/<tầng>; phần pending/resend thuộc Resume (UT-M8-03) | Thêm dòng vào docs/10 nếu muốn tách riêng ID |
