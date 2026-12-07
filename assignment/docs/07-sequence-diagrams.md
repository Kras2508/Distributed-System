# 07. Sequence diagram và activity

Cụm 5 node, quorum = 3 (tính cả GM). Mọi diagram viết bằng PlantUML trong `docs/diagrams/`, ảnh PNG ở `docs/diagrams/png/` (render bằng `scripts/render-uml.sh`).

| # | Kịch bản | Problem | Người demo |
|---|---|---|---|
| 7.1 | Tham gia phòng, bắt đầu ván, nhận vai | P5, SEC | Kras |
| 7.2 | Bỏ phiếu bình thường | P7, P9 | Kras |
| 7.3 | Đêm có barrier, GM chết trước khi commit kết quả | P6, P8 | Kras |
| 7.4 | GM chết và bầu GM mới | P1, P2, P3, P5 | Qbao |
| 7.5 | Retry trùng qua hai GM | P7 | Kras |
| 7.6 | Chia mạng 2–3, GM cũ quay lại | P4 | Qbao |
| 7.7 | Hai candidate cùng term (phản ví dụ v1) | P3, P4 | Qbao |
| 7.8 | Client mất node cửa ngõ, Resume | P1, P7 | Kras |
| 7.9 | Node khởi động lại: snapshot + replay + bù log | P5 | Qbao |
| 7.10 | Ghi kết quả ván bằng 2PC (Could) | Ch7 | Kras |

## 7.1 Tham gia phòng, bắt đầu ván, nhận vai

![7.1](diagrams/png/07a-tham-gia-bat-dau.png)

<sub>Nguồn PlantUML: [diagrams/07a-tham-gia-bat-dau.puml](diagrams/07a-tham-gia-bat-dau.puml)</sub>

## 7.2 Bỏ phiếu bình thường (P7, P9)

![7.2](diagrams/png/07b-bo-phieu.png)

<sub>Nguồn PlantUML: [diagrams/07b-bo-phieu.puml](diagrams/07b-bo-phieu.puml)</sub>

## 7.3 Đêm có barrier, GM chết trước khi commit kết quả (P6, P8)

![7.3](diagrams/png/07c-dem-barrier.png)

<sub>Nguồn PlantUML: [diagrams/07c-dem-barrier.puml](diagrams/07c-dem-barrier.puml)</sub>

> Nếu entry 54 của GM cũ đã tới đa số thì luật bầu cử bảo đảm GM mới có nó; NoOp commit sẽ commit luôn
> entry 54, PhaseController thấy đã có `NightResolved` nên không propose thêm. Apply còn bỏ qua
> `NightResolved` thứ hai cùng round (phòng thủ thêm, xem ADR-03).

## 7.4 GM chết và bầu GM mới (P1, P2, P3, P5)

![7.4](diagrams/png/07d-bau-gm.png)

<sub>Nguồn PlantUML: [diagrams/07d-bau-gm.puml](diagrams/07d-bau-gm.puml)</sub>

## 7.5 Retry trùng qua hai GM (P7)

![7.5](diagrams/png/07e-retry-trung.png)

<sub>Nguồn PlantUML: [diagrams/07e-retry-trung.puml](diagrams/07e-retry-trung.puml)</sub>

## 7.6 Chia mạng 2–3, GM cũ quay lại (P4)

![7.6](diagrams/png/07f-chia-mang.png)

<sub>Nguồn PlantUML: [diagrams/07f-chia-mang.puml](diagrams/07f-chia-mang.puml)</sub>

Client của Vote A chưa từng nhận ACK nên sẽ retry; không có action đã ACK nào bị mất (NFR-CON-01).

## 7.7 Hai candidate cùng term (phản ví dụ v1)

![7.7](diagrams/png/07g-hai-candidate.png)

<sub>Nguồn PlantUML: [diagrams/07g-hai-candidate.puml](diagrams/07g-hai-candidate.puml)</sub>

## 7.8 Client mất node cửa ngõ, Resume

![7.8](diagrams/png/07h-resume.png)

<sub>Nguồn PlantUML: [diagrams/07h-resume.puml](diagrams/07h-resume.puml)</sub>

## 7.9 Node khởi động lại: snapshot + replay + bù log

![7.9](diagrams/png/07i-khoi-dong-lai.png)

<sub>Nguồn PlantUML: [diagrams/07i-khoi-dong-lai.puml](diagrams/07i-khoi-dong-lai.puml)</sub>

## 7.10 Ghi kết quả ván bằng 2PC (Could)

![7.10](diagrams/png/07j-2pc.png)

<sub>Nguồn PlantUML: [diagrams/07j-2pc.puml](diagrams/07j-2pc.puml)</sub>

Khác 2PC kinh điển: quyết định của coordinator nằm trong log đã nhân bản, nên coordinator chết không làm
participant treo (Paxos Commit, Ch7). Nếu Stats trả VOTE-ABORT hoặc timeout trước khi có Decision → ABORT.

## 7.11 Activity: GM xử lý một lệnh ghi

![7.11 Activity](diagrams/png/07k-gm-xu-ly-lenh.png)

<sub>Nguồn PlantUML: [diagrams/07k-gm-xu-ly-lenh.puml](diagrams/07k-gm-xu-ly-lenh.puml)</sub>

> Kiểm tra luật game (đúng vai, còn sống, đúng pha, clientSeq) nằm **trong `apply`**, không chỉ ở GM
> trước khi append. Lý do: GM có thể kiểm trên trạng thái chưa có entry đang chờ; chỉ `apply` chạy trên
> đúng thứ tự offset ở mọi node. Kiểm trước ở GM chỉ để trả lỗi sớm (ADR-02).
