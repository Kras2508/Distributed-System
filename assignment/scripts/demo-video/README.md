# Quay video demo WolfNet (không cần tiếng)

Script `record.mjs` tự mở trang demo (`frontend/`) trong Chromium, bấm theo kịch bản demo
(docs/11, bảng *demo* của report) và lưu những gì trình duyệt hiển thị thành file `.mp4`. Mỗi bước có
một dòng chú thích ở cuối màn hình. Không cần quay màn hình và không cần thu tiếng.

Kết quả: `assignment/demo/wolfnet-demo.mp4`, dài khoảng 4–7 phút (tuỳ số vòng của ván), 1600×900.

## Các cảnh trong video

| # | Cảnh | Chứng minh |
|---|---|---|
| 0 | Cụm 5 node, 1 GM, quorum 3/5 | Kiến trúc |
| 1 | 6 người chơi join qua 5 node khác nhau, chủ phòng bắt đầu ván | Mỗi người chỉ thấy vai mình |
| 2 | Đặt bẫy *kill-after PhaseClosed*, chơi đêm 1: GM chết ngay sau khi ghi, GM mới ghi `NightResolved` đúng một lần | CON-05, AV-01 |
| 3 | Ban ngày: bỏ phiếu và **Kill GM** cùng lúc | Phiếu không mất, không trùng (CON-02) |
| 4 | `docker compose start` các node đã chết | Nạp snapshot + log, bắt kịp, hash khớp (FT-02) |
| 5 | **Cô lập GM (2 \| 3)**, rồi **Heal tất cả** | Phía thiểu số không commit, phía đa số bầu GM mới (CON-03) |
| 6 | Tab **Log nhân bản**, xếp theo offset rồi theo Lamport | Mọi node cùng log, gộp log nhân quả |
| 7 | Người đã chết thử bỏ phiếu → `NOT_ALIVE`; chơi tới hết ván | Kiểm luật trong apply (ADR-02), kết quả ván |

Thứ tự khác docs/11 ở một chỗ: *kill-after PhaseClosed* (bước 4 của docs/11) được làm ngay ở đêm 1, trước *Kill GM lúc bỏ phiếu* (bước 3). Lý do: video tự động không chọn được kết quả ván, nên cảnh cần ban đêm được làm ở đêm đầu tiên, khi chắc chắn ván còn chạy. Các node đã chết được khởi động lại (cảnh 4) trước khi chia mạng, vì chia 2 | 3 cần đủ 5 node.

Nếu ván kết thúc sớm (ví dụ treo trúng Sói duy nhất ngày 1) thì script bỏ qua cảnh 3 và 7, các cảnh còn lại vẫn chạy.

## Cần có

- Docker (Docker Compose v2), Node.js ≥ 20, `ffmpeg` (Fedora: `sudo dnf install ffmpeg`, Ubuntu: `sudo apt install ffmpeg`).
- Các cổng trống: 3001–3005, 4001–4005, 4100, 5001–5005, 5173.

## Các bước (chạy từ thư mục `assignment/`)

```bash
# 1) Cài đặt (lần đầu)
npm ci
(cd frontend && npm ci)
(cd scripts/demo-video && npm install && npx playwright install chromium)

# 2) Cụm MỚI TINH: mỗi lần cụm chỉ chơi một ván, nên luôn xoá dữ liệu cũ trước khi quay
docker compose down
rm -rf data/node-* data/stats
docker compose up -d --build
#    chờ ~10 s rồi kiểm có GM:  curl -s localhost:5001/status

# 3) Giao diện demo (để chạy ở một terminal riêng, hoặc thêm & ở cuối)
(cd frontend && npm run dev)            # http://localhost:5173

# 4) Quay
node scripts/demo-video/record.mjs      # → demo/wolfnet-demo.mp4

# 5) Dọn
docker compose down
```

Tuỳ chọn của `record.mjs`:

| Tuỳ chọn | Mặc định | Ý nghĩa |
|---|---|---|
| `--out <file>` | `demo/wolfnet-demo.mp4` | File ra; đuôi `.webm` thì không cần ffmpeg |
| `--url <url>` | `http://localhost:5173` | Địa chỉ trang demo |
| `--no-captions` | (có chú thích) | Bỏ dòng chú thích ở cuối màn hình |
| `--headed` | (chạy ẩn) | Mở cửa sổ Chromium để xem trực tiếp trong lúc quay |
| `WOLFNET_HOST=...` | `localhost` | Cụm chạy ở máy khác |

## Kiểm tra video trước khi nộp

- Script in từng bước ra terminal (`▶ ...`). Dòng cuối phải là `video: .../wolfnet-demo.mp4`, mã thoát 0.
- Nếu một bước lỗi, script in `✖ demo step failed: ...`, vẫn lưu phần video đã quay, và thoát mã 1.
  Khi đó làm lại **từ bước 2** (cụm phải mới tinh), vì cụm đã có một ván trong log.
- Mở video, xem nhanh: có GM mới sau mỗi lần kill, 5 node có `stateHash` ✓ sau khi heal và sau khi khởi động lại,
  cuối video có dòng "Phe ... thắng".

## Nộp

Tải `demo/wolfnet-demo.mp4` lên YouTube (chế độ *Không công khai*) hoặc Google Drive (chia sẻ "Bất kỳ ai có
đường liên kết"), rồi nộp đường liên kết. Thư mục `demo/` nằm trong `.gitignore`, không commit video vào repo.

## Ghi chú cho người (hoặc AI) chạy lại

- Không sửa code trong `src/` để video chạy được; nếu một bước lỗi, xem thông báo lỗi và trạng thái cụm
  (`curl localhost:500<id>/status`) trước.
- Nếu Docker không chạy được, có thể dùng cụm mô phỏng: `npm run demo:sim` thay cho bước 2. Khi đó
  node bị kill không khởi động lại bằng `docker compose start`: cảnh 4 sẽ lỗi, nên chỉ dùng cách này khi bắt buộc.
- Thời lượng pha lấy từ `config/cluster.json` (đêm 30 s, ngày 60 s). Bot hành động ngay nên pha thường đóng sớm
  nhờ barrier; chỉ khi có lệnh bị mất mới phải chờ hết giờ.
