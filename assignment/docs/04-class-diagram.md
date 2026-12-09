# 04. Class diagram

Chia 5 hình theo tầng để mỗi hình đọc được. Tên lớp khớp với file trong `src/`.
Ký hiệu: `<<interface>>` là TypeScript interface; `<<pure>>` là hàm/lớp không có side effect.

## 4.1 Hợp đồng chung giữa hai người (Qbao ↔ Kras)

![Hợp đồng ActionLogPort](diagrams/png/04a-hop-dong.png)

<sub>Nguồn PlantUML: [diagrams/04a-hop-dong.puml](diagrams/04a-hop-dong.puml)</sub>

![ForwardPort, SnapshotPort, FaultInjectorPort](diagrams/png/04b-hop-dong-phu.png)

<sub>Nguồn PlantUML: [diagrams/04b-hop-dong-phu.puml](diagrams/04b-hop-dong-phu.puml)</sub>

## 4.2 Tầng Transport (M1) — Qbao

![Tầng Transport](diagrams/png/04c-transport.png)

<sub>Nguồn PlantUML: [diagrams/04c-transport.puml](diagrams/04c-transport.puml)</sub>

## 4.3 Tầng Cluster + Replication (M2, M3, M4) — Qbao

![Tầng Cluster + Replication](diagrams/png/04d-cluster-replication.png)

<sub>Nguồn PlantUML: [diagrams/04d-cluster-replication.puml](diagrams/04d-cluster-replication.puml)</sub>

## 4.4 Tầng Game (M5, M6, M7) — Kras

![Tầng Game: state machine và GameState](diagrams/png/04e-game-state.png)

<sub>Nguồn PlantUML: [diagrams/04e-game-state.puml](diagrams/04e-game-state.puml)</sub>

![Tầng Game: luật chơi và PhaseController](diagrams/png/04f-game-rules.png)

<sub>Nguồn PlantUML: [diagrams/04f-game-rules.puml](diagrams/04f-game-rules.puml)</sub>

## 4.5 Tầng Interface (M8, M9, Stats) — Kras

![Tầng Interface: Gateway](diagrams/png/04g-gateway.png)

<sub>Nguồn PlantUML: [diagrams/04g-gateway.puml](diagrams/04g-gateway.puml)</sub>

![Tầng Interface: Admin và Client CLI](diagrams/png/04h-admin-client.png)

<sub>Nguồn PlantUML: [diagrams/04h-admin-client.puml](diagrams/04h-admin-client.puml)</sub>

> Stats (Could, KR-10): `src/stats/two-phase-coordinator.ts` (chạy trên GM, mỗi bước là một entry
> `StatsTxPrepare` → `StatsTxDecision` → `StatsTxDone`), `src/stats/stats-participant.ts` (ghi `pending` bền
> trước khi vote, idempotent theo txId, `--reject` để demo ABORT) và `src/stats/file-store.ts`. Bật bằng
> `createApp(id, { stats })` khi lõi cụm có RPC client tới Stats (cổng 4100); luồng xem docs/07 §7.10.
