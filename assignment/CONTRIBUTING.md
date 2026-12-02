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
- TypeScript `strict`. Không `any` trong `src/shared`, `src/replication/action-log.port.ts`, `src/game/entries.ts`.
- `src/game/**` không import từ `transport/`, `cluster/`, `replication/` (trừ `action-log.port.ts`).
- Mọi chỗ cần thời gian hoặc ngẫu nhiên trong lõi nhận `Clock` / `Random` qua constructor để test được.
- Log bằng pino, mọi dòng có `nodeId`, `term`, `lamport`.

## Test
- `npm test` — unit + integration InMemory, phải < 60 s.
- Test cụm chạy nhiều seed: `SEEDS=200 npm run test:cluster`.
- Tên test bắt đầu bằng ID trong docs/10, ví dụ `it('CT-03 two candidates same term → at most one GM', ...)`.
