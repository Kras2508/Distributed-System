# Quy trình PR + Claude tự review

```
feature branch (qb/..., kr/...) ──PR──► dev ──PR (chỉ Kras)──► main
                                        │
   GitHub Actions trên mỗi PR ◄─────────┘
   ├─ WolfNet CI (job "test"): npm ci, typecheck, test:ci (test + kiến trúc + coverage)  → bắt buộc xanh mới merge vào dev
   └─ Claude PR Review (job "review"): chọn model theo file (Opus lõi consensus / Sonnet code > 80 dòng / Haiku còn lại),
         đọc diff theo REVIEW.md, đăng ĐÚNG MỘT comment ở cuối PR:
         "✅ OK — sẵn sàng merge" | "❌ Cần sửa" (+ @tác giả) + bảng lỗi + phân tích chi tiết từng lỗi
❌ → tác giả sửa, push thêm commit vào cùng branch → CI + Claude chạy lại
✅ + CI xanh → Kras đọc lại, merge vào dev. Gom đủ tính năng → Kras mở PR dev → main và merge.
```

## Quyền trên nhánh (ruleset của repo, đã bật)

| Nhánh | Qbao (write) | Kras (admin) |
|---|---|---|
| `main` | Không push, không merge, không xoá | Toàn quyền (bypass) |
| `dev` | Chỉ **tạo PR**; không push thẳng, không merge, không xoá | Merge PR (CI phải xanh), bypass khi cần |
| `qb/*`, `kr/*`, ... | Push tự do | Push tự do |

Xem/sửa: Settings → Rules → Rulesets (`main: only admin can update`, `dev: PR only, CI green, admin merges`).

Workflow: [.github/workflows/claude-pr-review.yml](../../.github/workflows/claude-pr-review.yml),
checklist: [REVIEW.md](../REVIEW.md), CI: [.github/workflows/wolfnet-ci.yml](../../.github/workflows/wolfnet-ci.yml).

## Cài đặt một lần (Kras, chủ repo)

1. **Cài Claude GitHub App** cho repo `Distributed-System`: mở https://github.com/apps/claude → Install →
   chọn "Only select repositories" → `Distributed-System`.
2. **Tạo token Claude** (dùng gói Claude Pro/Max): trong terminal chạy
   ```bash
   claude setup-token
   ```
   Copy token in ra, rồi lưu thành secret của repo (không dán token vào chat hay commit):
   ```bash
   gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo Kras2508/Distributed-System
   # dán token khi được hỏi
   ```
   Nếu dùng API key thay vì gói: `gh secret set ANTHROPIC_API_KEY ...` và trong workflow đổi
   `claude_code_oauth_token` thành dòng `anthropic_api_key` đang comment sẵn.
   (Cách nhanh: chạy `/install-github-app` trong Claude Code, nó làm bước 1–2 và mở PR tạo workflow —
   nếu dùng cách này, giữ workflow của repo này và xoá file workflow trùng nó tạo ra.)
3. Qbao (`qbao-915`) đã là collaborator quyền Write — push branch thẳng vào repo, **không dùng fork**
   (workflow bỏ qua PR từ fork và PR từ fork không có secret).
4. **Tắt Copilot auto-review** nếu không muốn nó review song song với Claude: trang cài đặt Copilot của
   tài khoản (github.com/settings/copilot) → tắt mục tự động review pull request. Nếu không tắt, Copilot
   vẫn comment (và có thể báo hết quota) nhưng không ảnh hưởng Claude.

## Mỗi lần làm task (cả hai người)

```bash
git switch dev && git pull
git switch -c qb/05-election          # hoặc kr/03-night-resolver — luôn tách từ dev
# ... code + test ...
cd assignment && npm run typecheck && npm run test:ci
git add -A && git commit -m "feat(m3): vote once per term [QB-05]"
git push -u origin qb/05-election
gh pr create --base dev --title "[QB-05] Bầu GM theo term" --body "Task QB-05. FR M3-01..05. Test: UT-M3-01, CT-01, CT-03."
```

- Sau 2–5 phút, Claude comment trên PR. GitHub tự gửi thông báo cho tác giả PR.
- Bị "❌ Cần sửa": sửa và `git push` thêm commit vào cùng branch, Claude tự review lại.
- Muốn hỏi Claude thêm trên PR: cần thêm workflow `@claude` (chạy `/install-github-app` sẽ tạo `claude.yml`).
- PR nháp (Draft) không bị review; bấm "Ready for review" khi xong.
- Kras merge vào `dev` khi: Claude ✅, CI xanh, và đã tự đọc qua. Dùng "Squash and merge".
- Lên `main` (trước mốc demo/nộp): `gh pr create --base main --head dev --title "Release: ..."`, Kras merge.
- File workflow phải **giống hệt** bản trên `main` thì Claude mới chạy; sửa workflow thì Kras push lên `main` rồi `dev`.

## Tiết kiệm quota
- Model tự chọn theo file thay đổi; bảng và label ghi đè ở [REVIEW.md](../REVIEW.md#chọn-model-reviewer-tiết-kiệm-quota).
- Đang làm dở → mở PR **Draft** (không bị review). Xong mới bấm "Ready for review".
- Gom commit rồi push một lần: mỗi lần push = một lượt review. Push liên tiếp thì lượt cũ tự bị huỷ.
- PR vặt (sửa chữ, đổi tên): gắn label `review:skip`.

## Giới hạn
- Claude chỉ comment; nó không approve, không merge, không push code.
- Review của Claude không thay việc đọc code: nó có thể sót lỗi hoặc báo nhầm. Người merge vẫn quyết định.
- Mỗi lần review dùng quota gói Claude (hoặc tiền API) của chủ token.
