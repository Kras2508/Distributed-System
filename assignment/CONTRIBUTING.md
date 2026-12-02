# Quy trình làm việc

## Branch và commit
- `main` luôn chạy được (`npm test` xanh). Không push thẳng vào `main` trừ sửa docs/tasks.
- Branch: `qb/<id>-<tên>` (Qbao), `kr/<id>-<tên>` (Kras), `chore/<tên>` cho việc chung.
- Commit theo Conventional Commits, ghi task ID: `feat(m3): vote-once per term [QB-05]`, `test(m7): night actions commute [KR-03]`.

## Pull request
- Một PR = một task (hoặc nửa task nếu lớn). Mô tả: task ID, FR liên quan, cách test.
- Người kia review trong 12 giờ. Review tập trung vào: có vi phạm bất biến safety không, có test không.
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
