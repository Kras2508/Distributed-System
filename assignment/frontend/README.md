# WolfNet — giao diện demo (web)

Một trang web cho cả buổi demo: chơi nhiều người chơi cùng lúc, mỗi người nối một node khác nhau, xem trạng thái
cụm 5 node, tiêm lỗi, và xem log nhân bản. Vite + React + TypeScript; nói chuyện với backend đúng theo giao thức
của docs/08 (Socket.IO `/game` ở cổng `300x`, HTTP admin ở cổng `500x`).

## Chạy

```bash
# 1) Backend: chọn một trong hai
npm run demo:sim                 # (ở thư mục assignment) cụm 5 node MÔ PHỎNG, dùng khi lõi Raft (startCore) chưa xong
docker compose up --build        # cụm thật, khi startCore đã cài (QB-07/QB-08)

# 2) Giao diện
cd frontend
npm install                      # lần đầu
npm run dev                      # mở http://localhost:5173
```

- Cụm ở máy khác: `WOLFNET_HOST=192.168.1.10 npm run dev` (proxy admin) và `VITE_WOLFNET_HOST=192.168.1.10` (Socket.IO).
- Deadline pha khi mô phỏng: `NIGHT_MS=20000 DAY_MS=30000 npm run demo:sim` (mặc định lấy từ `config/cluster.local.json`).
- Trình duyệt gọi HTTP admin qua proxy của Vite (`/admin/<id>/...` → `:500<id>`) vì admin không bật CORS.

### Chế độ mô phỏng (`npm run demo:sim`)

`scripts/demo/sim.ts` chạy 5 node trong một tiến trình. Mỗi node chạy **code thật** của game, gateway Socket.IO và
HTTP admin (`createApp`). Chỉ lõi nhân bản được thay bằng một mô hình đơn giản (`scripts/demo/sim-cluster.ts`):

- entry commit khi GM nối được đa số 3/5;
- GM chết hoặc mất đa số thì bị hạ sau 1,5 s; sau 1,5–3 s, node mới nhất trong nhóm đa số lên GM ở term + 1 và commit NoOp;
- partition / pause / drop / delay lấy từ FaultInjector thật của từng node;
- kill đóng cổng của node; "Khởi động lại" nạp lại snapshot và log của node đó.

Đây **không phải** Raft (không có RequestVote, không có xung đột log). Khi lõi thật xong thì demo bằng `docker compose`;
giao diện giữ nguyên, chỉ nút "Khởi động lại" đổi thành gợi ý `docker compose start node-<id>`.

## Màn hình

**Cụm 5 node** (luôn ở trên cùng, cập nhật mỗi giây từ `GET /status`)

- Mỗi node: vai (👑 GM / BACKUP / CANDIDATE / DOWN), term, leader, commit/applied, Lamport, `stateHash`
  (✓ khi trùng với các node đã bắt kịp, ≠ đỏ khi lệch), node nào nó đang nghe thấy, các lỗi đang bật.
- Nút theo node: Kill, Heal, Pause n giây, Drop n %, Delay n ms, Khởi động lại (khi mô phỏng).
- Nút chung: **Kill GM**, **Kill GM ngay sau khi ghi `<loại entry>`** (`/fault/kill-after`), **Chia mạng A | B**
  (chọn nhóm A bằng checkbox), **Cô lập GM (2 | 3)**, **Heal tất cả**.

**Người chơi** (mỗi thẻ là một client riêng, phiên lưu trong localStorage nên tải lại trang vẫn Resume được)

- `+ 6 người chơi` tạo nhanh 6 người, lần lượt nối node 1, 2, 3, 4, 5, 1… (người đầu tiên là chủ phòng).
- Thẻ người chơi: chấm kết nối, node cửa ngõ (đổi tay được), vai của mình, pha + đồng hồ, danh sách người chơi với nút
  hành động hợp lệ lúc đó (Cắn / Bảo vệ / Soi ban đêm, Treo ban ngày, số phiếu hiện tại), thông tin riêng (kết quả soi,
  bầy Sói chọn ai), lệnh đang chờ ACK (requestId, số lần gửi), kết quả ACK (offset đã commit hoặc lý do reject),
  dòng sự kiện theo offset và nhật ký kết nối (đổi node, Resume bù bao nhiêu sự kiện).
- `▶ Chủ phòng bắt đầu ván`, `🤖 Mọi người tự hành động` (mỗi người làm một hành động hợp lệ ngẫu nhiên).
- `hiện cả lệnh sai`: hiện nút cho cả lựa chọn không hợp lệ để demo `Rejected(...)` (ví dụ Sói cắn Sói → `BAD_TARGET`).

**Log nhân bản**: log đã commit lấy từ `GET /log` của mọi node, xếp theo offset hoặc theo Lamport (gộp log); cột
"có ở node" cho thấy node bị cô lập thiếu entry mới và bắt kịp sau khi heal.

## Kịch bản demo gợi ý (docs/11)

| Bước | Làm trên giao diện | Thấy gì |
|---|---|---|
| 1 | `+ 6 người chơi`, `▶ Chủ phòng bắt đầu ván` | Mỗi người nhận vai riêng; Sói thấy đồng đội; hash 5 node bằng nhau |
| 2 | Chơi một đêm (bấm tay hoặc 🤖) | Đủ người hành động → pha đóng ngay (barrier), kết quả đêm, Tiên tri thấy kết quả soi |
| 3 | Ban ngày bấm **Kill GM** rồi bỏ phiếu ngay | Thẻ GM chuyển DOWN, 1,5–3 s sau có GM mới term + 1; người chơi ở node chết tự đổi node, Resume, gửi lại lệnh cùng requestId; phiếu không mất, không trùng |
| 4 | **Kill GM ngay sau khi ghi** `NightResolved`, rồi chơi hết đêm | GM chết đúng lúc; GM mới không tính lại lần hai; tab Log chỉ có một `NightResolved` cho đêm đó |
| 5 | **Cô lập GM (2 \| 3)** | Phía 2 node thành CANDIDATE, không commit được; người chơi ở đó thấy "cụm đang chờ GM"; phía 3 node bầu GM mới. **Heal tất cả**: node bị cô lập bắt kịp, hash khớp |
| 6 | **Khởi động lại** node đã kill | Node nạp snapshot + log, bắt kịp, hash khớp |
| 7 | Bật `hiện cả lệnh sai`, thử Sói cắn Sói / người chết bỏ phiếu | ACK đỏ với lý do (`BAD_TARGET`, `NOT_ALIVE`…); lệnh vẫn nằm trong log (kiểm luật trong `apply`, ADR-02) |
