# Report diagrams (English)

Source for every figure in the report: `report/diagrams/diagrams-N.puml` (PlantUML, standard UML,
black and white, hand-drawn style, orthogonal connectors; shared style in `docs/diagrams/style.iuml`).
Render with `npm run diagrams`; `diagrams-N.puml` becomes `report/figures/diagrams-N.png` and the PDF is
rebuilt. The LaTeX refers to the file names, so keep them. The Vietnamese versions for the team live in
`docs/diagrams/`.

| File | Figure |
|---|---|
| diagrams-1b | Actor generalisation |
| diagrams-1 | Use cases: players |
| diagrams-1c | Use cases: host and night roles |
| diagrams-2 | Use cases: operations and system |
| diagrams-3 | C4 level 1: context |
| diagrams-4 | C4 level 2: containers |
| diagrams-5 | C4 level 3: components inside one node |
| diagrams-6 | Write path and event path |
| diagrams-7 | Deployment |
| diagrams-8 | Class diagram: the shared contract (ActionLogPort) |
| diagrams-8b | Class diagram: secondary ports |
| diagrams-9 | Class diagram: transport layer (M1) |
| diagrams-10 | Class diagram: cluster and replication (M2, M3, M4) |
| diagrams-11 | Class diagram: game state and state machine (M5, M7) |
| diagrams-11b | Class diagram: game rules and PhaseController (M6, M7) |
| diagrams-12 | Class diagram: gateway (M8) |
| diagrams-12b | Class diagram: admin and CLI clients (M9) |
| diagrams-13 | ERD: data on disk |
| diagrams-13b | ERD: game views from the log |
| diagrams-13c | ERD: round views from the log |
| diagrams-14 | State machine: node role |
| diagrams-15 | State machine: game phases |
| diagrams-16 | State machine: client connection |
| diagrams-17 | Sequence: join, start, receive role |
| diagrams-18 | Sequence: normal vote |
| diagrams-19 | Sequence: night barrier, GM crashes before the result commits |
| diagrams-20 | Sequence: GM crash and election |
| diagrams-21 | Sequence: duplicate retry across two GMs |
| diagrams-22 | Sequence: 2–3 partition and the old GM returns |
| diagrams-23 | Sequence: two candidates in the same term |
| diagrams-24 | Sequence: client loses its entry node and resumes |
| diagrams-25 | Sequence: node restart, snapshot, replay, catch-up |
| diagrams-26 | Sequence: recording the result with 2PC (Could) |
| diagrams-27 | Activity: how the GM handles one write |
