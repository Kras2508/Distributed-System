# Quy trình PR + Claude tự review

```
Qbao/Kras: branch qb/05-election ──push──► mở PR vào main
                                            │
           GitHub Actions ◄─────────────────┘
           ├─ WolfNet CI: npm ci, typecheck, test        (tab Checks)
           └─ Claude PR Review: đọc diff theo REVIEW.md
                 ├─ comment inline ở dòng có lỗi
                 └─ 1 comment tổng kết: "✅ OK — sẵn sàng merge" | "❌ Cần sửa" (+ @tác giả)
❌ → tác giả sửa, push thêm commit → Claude review lại tự động
✅ + CI xanh → Kras đọc lại và bấm Merge
```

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
   (Cách tắt: chạy `/install-github-app` trong Claude Code, nó làm bước 1–2 và mở PR tạo workflow —
   nếu dùng cách này, giữ workflow của repo này và xoá file workflow trùng nó tạo ra.)
3. **Mời Qbao làm collaborator** (quyền Write), để Qbao push branch thẳng vào repo:
   ```bash
   gh api -X PUT repos/Kras2508/Distributed-System/collaborators/<github-username-của-Qbao> -f permission=push
   ```
   Không dùng fork: workflow mặc định bỏ qua PR từ fork và PR từ fork không có secret.
4. **Bảo vệ nhánh main** (khuyên dùng): Settings → Branches → Add rule cho `main` →
   "Require a pull request before merging" + "Require status checks to pass" (chọn `test` của WolfNet CI).
   Repo private trên gói Free có thể không bật được rule này; khi đó cả nhóm tự giữ quy ước không push thẳng vào main.

## Mỗi lần làm task (cả hai người)

```bash
git switch main && git pull
git switch -c qb/05-election          # hoặc kr/03-night-resolver
# ... code + test ...
cd assignment && npm run typecheck && npm test
git add -A && git commit -m "feat(m3): vote once per term [QB-05]"
git push -u origin qb/05-election
gh pr create --base main --title "[QB-05] Bầu GM theo term" --body "Task QB-05. FR M3-01..05. Test: UT-M3-01, CT-01, CT-03."
```

- Sau 2–5 phút, Claude comment trên PR. GitHub tự gửi thông báo cho tác giả PR.
- Bị "❌ Cần sửa": sửa và `git push` thêm commit vào cùng branch, Claude tự review lại.
- Muốn hỏi Claude thêm trên PR: cần thêm workflow `@claude` (chạy `/install-github-app` sẽ tạo `claude.yml`).
- PR nháp (Draft) không bị review; bấm "Ready for review" khi xong.
- Kras merge khi: Claude ✅, CI xanh, và đã tự đọc qua. Dùng "Squash and merge".

## Giới hạn
- Claude chỉ comment; nó không approve, không merge, không push code.
- Review của Claude không thay việc đọc code: nó có thể sót lỗi hoặc báo nhầm. Người merge vẫn quyết định.
- Mỗi lần review dùng quota gói Claude (hoặc tiền API) của chủ token.
