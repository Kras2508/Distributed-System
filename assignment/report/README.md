# Báo cáo thiết kế (LaTeX, tiếng Anh)

- Bản PDF: [main.pdf](main.pdf) — 66 trang, mẫu HCMUT giống lab1.
- Nguồn: [main.tex](main.tex) + [section/](section/). Hình: [diagrams/](diagrams/) (PlantUML, tiếng Anh; danh sách ở [diagrams.md](diagrams.md)) → `figures/diagrams-N.png`.
- Build lại: `npm run diagrams` (render hình + `latexmk`), hoặc chỉ `cd report && latexmk -pdf main.tex`.
- Thêm/sửa hình: sửa `diagrams/diagrams-N.puml` rồi chạy `npm run diagrams`, **giữ tên file** vì báo cáo gọi theo tên.
- Bản tiếng Việt cho nhóm vẫn ở `docs/`. Sửa thiết kế thì sửa cả hai nơi.

## Chương và người phụ trách cập nhật

Phần thiết kế (chương 1–8, phụ lục) đã viết xong. Khi có code, mỗi người cập nhật chương mình phụ trách
nếu thiết kế đổi, và bổ sung số liệu đo thật + ảnh chụp demo vào chương 9.

| File | Chương | Phụ trách | Duyệt |
|---|---|---|---|
| section/1_intro.tex | 1 Introduction | Kras | Qbao |
| section/2_model.tex | 2 System model, P1–P9, v1→v2 | Qbao | Kras |
| section/3_requirements.tex | 3 Use cases, FR, NFR | Kras | Qbao |
| section/4_architecture.tex | 4 Architecture (C4, layers, deployment) | Qbao | Kras |
| section/5_detailed.tex | 5 Class, data model, state machines | Qbao (M1–M4), Kras (M5–M9) | chéo |
| section/6_algorithms.tex | 6.1–6.3 election, replication, recovery | Qbao | Kras |
| section/6_algorithms.tex | 6.4–6.6 night, ordering, exactly-once, 2PC | Kras | Qbao |
| section/7_communication.tex | 7 RPC, pub/sub, security | Kras | Qbao |
| section/8_scenarios.tex | 8 Sequence diagrams | cả hai | — |
| section/9_testing.tex | 9 Verification + **kết quả đo** | Qbao (FT, AV, CON-03) + Kras (PERF, CON-02/04/05) | chéo |
| section/10_plan.tex, 11_conclusion.tex, 12_appendix.tex | Plan, conclusion, ADR, Q&A | cả hai | — |

## Bảng phân công đưa vào báo cáo

| Thành viên | Công việc | Tỷ lệ |
|---|---|---|
| Qbao | M1 Transport/RPC tự viết, M2 cluster, M3 bầu GM theo term, M4 log replication + snapshot + phục hồi, test cụm và bất biến, đo failover | 50% |
| Kras | M5 đồng hồ logic, M6 barrier + kết quả đêm, M7 luật game tất định, M8 gateway/client/pub-sub/bảo mật, M9 admin + Docker, đo hiệu năng và nhất quán | 50% |

## Checklist trước khi nộp
- [ ] Bỏ mọi chữ "Java" trong slide cũ; ghi "TypeScript/NestJS, lõi DS tự viết".
- [ ] Bảng P1–P9 khớp docs/01.
- [ ] Mọi số liệu NFR là số đo thật, ghi ngày đo và cấu hình máy.
- [ ] Áp dụng các sửa trong docs/12 (ADR-01…04) vào bản v2.
- [ ] Mỗi hình có chú thích và được nhắc trong văn bản.
