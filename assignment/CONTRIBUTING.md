# Quy trình làm việc

## Branch và commit
- Nhánh: `main` (bản ổn định, chỉ Kras merge) ← `dev` (tích hợp, chỉ nhận PR) ← nhánh tính năng.
- Nhánh tính năng tách từ `dev`: `qb/<id>-<tên>` (Qbao), `kr/<id>-<tên>` (Kras), `chore/<tên>` cho việc chung.
- Quyền được ép bằng ruleset của repo; chi tiết ở [tasks/claude-review.md](tasks/claude-review.md).
- Commit theo Conventional Commits, ghi task ID: `feat(m3): vote-once per term [QB-05]`, `test(m7): night actions commute [KR-03]`.

## Pull request
- PR vào `dev`. Một PR = một task (hoặc nửa task nếu lớn). Mô tả: task ID, FR liên quan, cách test.
- Claude tự review theo [REVIEW.md](REVIEW.md); người kia đọc thêm trong 12 giờ. Kras merge.
- Đổi file hợp đồng (xem tasks/README.md) → PR riêng, cả hai approve.

## Code
- TypeScript `strict`. Không `any` trong `src/shared/`.
- `src/game/**` chỉ import `src/shared/` (không `transport/`, `cluster/`, `replication/`). Mọi hợp đồng dùng chung nằm ở `src/shared/ports/` (interface) và `src/shared/types/` (kiểu dữ liệu: entries, envelope, status); `shared` không import tầng nào.
- Mọi chỗ cần thời gian hoặc ngẫu nhiên trong lõi nhận `Clock` / `Random` qua constructor để test được.
- Log bằng pino, mọi dòng có `nodeId`, `term`, `lamport`.

## Test
- `npm test` — unit + integration InMemory + test kiến trúc, phải < 60 s.
- `npm run test:ci` — như CI: `npm test` có coverage rồi `scripts/check-coverage.mjs` (≥ 80% dòng mỗi file ở
  `src/{transport,cluster,replication,game}`, ≥ 70% phần còn lại; file còn `throw new Error('TODO …')` được bỏ qua).
- `npm run test:arch` — chỉ test kiến trúc, chạy nhanh trước khi push.
- Test cụm chạy nhiều seed: `SEEDS=200 npm run test:cluster`.
- Tên test bắt đầu bằng ID trong docs/10, ví dụ `it('CT-03 two candidates same term → at most one GM', ...)`.
- Test unit đặt ở `test/unit/<tầng của file được test>/<tên-file>.spec.ts`; test cụm ở `test/integration/`.
- Test phải **bắt được lỗi**: expected lấy từ FR/docs (không chép output hiện tại), dùng fake timer và seed cố định,
  không dùng cổng mạng cố định. Claude kiểm phần này khi review (REVIEW.md #26–30).

## Test kiến trúc

`test/architecture/` đọc mã nguồn bằng TypeScript compiler API và chạy trong `npm test`. Khi đỏ, thông báo ghi rõ
file, dòng và lý do. Không sửa các test này trong PR tính năng; muốn đổi luật → PR `chore/` riêng, cả hai đồng ý.

| ID | Luật | Nguyên lý |
|---|---|---|
| AT-L-01 | Import đúng chiều tầng. Mọi hợp đồng nằm ở `src/shared/` và ai cũng import được; `game` chỉ biết `shared`; `gateway`/`admin` chỉ biết `shared` (+ game cho gateway); `transport` không biết tầng trên; `shared` không import tầng nào | DIP, Clean Architecture |
| AT-L-02 | Không file nào ngoài `main.ts` import `src/bootstrap/` | Composition root |
| AT-L-03 | Không import vòng lúc chạy | ADP |
| AT-L-04 | `new TcpTransport/LogStore/RaftActionLog/...` chỉ trong `src/bootstrap/`, `src/main.ts`, `test/` | DIP |
| AT-L-06 | `src/shared/` không import package ngoài hay `node:*` (chỉ kiểu và interface, tái sử dụng được) | Tái sử dụng |
| AT-L-05 | `test/unit/` chia theo tầng | Tránh conflict |
| AT-P-01 | `src/game/` (trừ `phase-controller.ts`) không `Math.random`, `Date.now`, `process.env`, timer, fs/net, crypto random | Tất định (A7, FR-M7-03) |
| AT-P-02 | Không `console.*` trong `src/` (dùng pino) | NFR-OBS-01 |
| AT-S-01 | File ≤ 300 dòng | SRP |
| AT-S-02 | Lớp ≤ 10 method public | SRP |
| AT-S-03 | Interface ≤ 8 method | ISP |
| AT-T-01 | File `src/` có logic (không phải stub TODO, port, bootstrap) được ít nhất một test import | Có test |
| AT-T-02 | Mỗi `it` có `expect`/`assert` | Test có khẳng định |
| AT-T-03 | Không `.only`, `.skip`, `xit`, `xdescribe` | Không bỏ test |
| AT-T-04 | Tên test bắt đầu bằng ID (`UT-`, `CT-`, `CH-`, `AT-`) | Truy vết docs/10 |
| AT-T-05 | Test unit nằm đúng thư mục tầng của code nó kiểm | Tránh conflict |

OCP, LSP và chất lượng nội dung test không đo được bằng máy: Claude review theo REVIEW.md #21–30.
