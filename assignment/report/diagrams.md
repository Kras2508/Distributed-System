# Report diagrams (English)

Source for every figure in the report. Render with `npm run diagrams:report`;
block N becomes `figures/diagrams-N.png`. Keep the order: the report refers to the numbers.
The Vietnamese versions for the team live in `docs/`.

1. Use cases: players

```mermaid
flowchart LR
  P(["👤 Player"])
  H(["👤 Host"])
  W(["👤 Wolf"])
  G(["👤 Guard"])
  S(["👤 Seer"])
  subgraph WolfNet["WolfNet system"]
    direction TB
    UC01(["UC01 Join room"])
    UC02(["UC02 Start game"])
    UC03(["UC03 Receive secret role"])
    UC05(["UC05 See night result"])
    UC06(["UC06 Vote to hang"])
    UC07(["UC07 See day result / game end"])
    UC08(["UC08 Reconnect (Resume)"])
    UC04a(["UC04a Kill"])
    UC04b(["UC04b Protect"])
    UC04c(["UC04c Inspect"])
    UC04(["UC04 Night action"])
    UC09(["UC09 Verify token"])
  end
  P --- UC01 & UC03 & UC05 & UC06 & UC07 & UC08
  H --- UC02
  W --- UC04a
  G --- UC04b
  S --- UC04c
  H -. generalises .-> P
  W -. generalises .-> P
  G -. generalises .-> P
  S -. generalises .-> P
  UC04a -. extend .-> UC04
  UC04b -. extend .-> UC04
  UC04c -. extend .-> UC04
  UC03 & UC04 & UC06 & UC08 -. include .-> UC09
```

2. Use cases: operations and system

```mermaid
flowchart LR
  O(["👤 Operator"])
  T(["⏱ Phase timer"])
  subgraph WolfNet["WolfNet system"]
    direction TB
    UC11(["UC11 View cluster status"])
    UC12(["UC12 Inject faults"])
    UC13(["UC13 Restart a node"])
    UC14(["UC14 Merge logs by Lamport time"])
    UC10(["UC10 Close phase (barrier)"])
    UC04(["UC04 Night action"])
    UC06(["UC06 Vote to hang"])
    UC07(["UC07 End game"])
    UC15(["UC15 Record result (2PC, Could)"])
  end
  ST(["🗄 Stats service"])
  O --- UC11 & UC12 & UC13 & UC14
  T --- UC10
  UC04 -. ends with .-> UC10
  UC06 -. ends with .-> UC10
  UC07 -. include .-> UC15
  UC15 --- ST
```

3. C4 level 1: context

```mermaid
flowchart TB
  player["👤 Player<br/>(client CLI)"]
  op["👤 Operator<br/>(admin CLI)"]
  wolf["WolfNet<br/>5-node cluster that runs a Werewolf game<br/>and elects a new Game Master on failure"]
  stats["Stats service<br/>(Could) stores game results"]
  player -- "WebSocket (Socket.IO)<br/>commands + events" --> wolf
  op -- "HTTP admin<br/>status, fault injection" --> wolf
  wolf -- "TCP RPC<br/>2PC PREPARE/COMMIT" --> stats
```

4. C4 level 2: containers

```mermaid
flowchart LR
  subgraph clients["Clients"]
    c1["Client CLI #1"]
    c2["Client CLI #2"]
    c3["Client CLI #n"]
    adm["Admin CLI"]
  end
  subgraph cluster["WolfNet cluster (Docker Compose, network wolfnet)"]
    n1["node-1<br/>ws:3001 rpc:4001 admin:5001"]
    n2["node-2<br/>ws:3002 rpc:4002 admin:5002"]
    n3["node-3<br/>ws:3003 rpc:4003 admin:5003"]
    n4["node-4<br/>ws:3004 rpc:4004 admin:5004"]
    n5["node-5 (GM, term t)<br/>ws:3005 rpc:4005 admin:5005"]
    d1[("data/node-1")]
    d5[("data/node-5")]
  end
  st["stats-service<br/>rpc:4100 (Could)"]
  c1 -- ws --> n1
  c2 -- ws --> n2
  c3 -- ws --> n4
  adm -- http --> n1 & n2 & n3 & n4 & n5
  n5 <-->|"AppendEntries / RequestVote / Forward<br/>TCP length-prefix + JSON"| n1 & n2 & n3 & n4
  n1 --- d1
  n5 --- d5
  n5 -. 2PC .-> st
```

5. C4 level 3: components inside one node

```mermaid
flowchart TB
  subgraph node["One node (identical on all 5 nodes)"]
    direction TB
    subgraph L5["Layer 5: Interface"]
      gw["GameGateway (Socket.IO)<br/>M8"]
      admin["AdminController (HTTP)<br/>M9"]
    end
    subgraph L4["Layer 4: Application / Game"]
      fwd["CommandForwarder<br/>M8"]
      pub["EventPublisher<br/>M8"]
      sm["GameStateMachine.apply()<br/>M7 (pure, deterministic)"]
      pc["PhaseController<br/>M6 (runs on the GM only)"]
      auth["TokenService<br/>M8"]
    end
    subgraph L3["Layer 3: Replication"]
      port{{"ActionLogPort<br/>propose() / onCommitted()"}}
      rep["ReplicationService<br/>M4"]
      log["LogStore (log.jsonl)"]
      snap["SnapshotStore"]
    end
    subgraph L2["Layer 2: Cluster"]
      cons["ConsensusModule<br/>role, term, votedFor M3"]
      fd["ElectionTimer / FailureDetector M2"]
      meta["MetaStore (meta.json)"]
      clk["LamportClock / VectorClock M5"]
    end
    subgraph L1["Layer 1: Transport"]
      rpc["RpcServer / RpcClient<br/>stub + skeleton M1"]
      tcp["TcpTransport | InMemoryTransport"]
      fi["FaultInjector"]
    end
  end
  gw --> auth
  gw --> fwd
  fwd -- "Forward RPC to GM" --> rpc
  fwd -- "if this node is GM" --> port
  pc --> port
  port --> rep
  rep --> log
  rep --> snap
  rep --> cons
  rep -- "onCommitted(entry)" --> sm
  sm --> pub
  sm --> pc
  pub --> gw
  cons --> fd
  cons --> meta
  cons --> rpc
  rep --> rpc
  rpc --> clk
  rpc --> tcp
  tcp --> fi
  admin --> fi
  admin --> cons
```

6. Write path and event path

```mermaid
flowchart LR
  subgraph write["Write path (downwards)"]
    direction TB
    a1["Client"] --> a2["Gateway of entry node"] --> a3["Forward RPC"] --> a4["GM: validate, dedup"] --> a5["LogStore.append + fsync"] --> a6["AppendEntries to 4 backups"] --> a7["Majority acked → commit"]
  end
  subgraph read["Event path (upwards)"]
    direction TB
    b1["commitOffset reaches entry node<br/>(AppendEntries / heartbeat)"] --> b2["apply(state, entry)"] --> b3["EventPublisher filters by permission"] --> b4["Socket.IO emit with offset"] --> b5["Client drops offsets already seen"]
  end
  write --> read
```

7. Deployment

```mermaid
flowchart TB
  subgraph host["Demo machine (Linux, Docker)"]
    subgraph net["docker network: wolfnet (bridge)"]
      direction LR
      s1["container node-1<br/>NODE_ID=1"]
      s2["container node-2<br/>NODE_ID=2"]
      s3["container node-3<br/>NODE_ID=3"]
      s4["container node-4<br/>NODE_ID=4"]
      s5["container node-5<br/>NODE_ID=5"]
      sst["container stats (Could)"]
    end
    v["volumes: ./data/node-1..5"]
    cli["Terminals: client CLI x N, admin CLI"]
  end
  cli -- "localhost:3001..3005" --> net
  cli -- "localhost:5001..5005" --> net
  net --- v
```

8. Class diagram: the shared contract

```mermaid
classDiagram
  direction LR
  class ActionLogPort {
    <<interface>>
    +propose(cmd: ProposedEntry) Promise~ProposeResult~
    +onCommitted(handler) void
    +onRoleChanged(handler) void
    +lastApplied() number
    +roleInfo() RoleInfo
  }
  class ProposedEntry {
    +type: EntryType
    +requestId?: string
    +clientId?: string
    +clientSeq?: number
    +payload: EntryPayload
  }
  class LogEntry {
    +term: number
    +offset: number
    +lamport?: number
  }
  class ProposeResult {
    +offset: number
    +term: number
  }
  class RoleInfo {
    +role: Role
    +term: number
    +leaderId: number
    +ready: boolean
  }
  class RaftActionLog
  class FakeActionLog {
    +committed: LogEntry[]
  }
  ActionLogPort <|.. RaftActionLog : core cluster
  ActionLogPort <|.. FakeActionLog : game tests
  ActionLogPort ..> ProposedEntry
  ActionLogPort ..> LogEntry
  ActionLogPort ..> ProposeResult
  ActionLogPort ..> RoleInfo
  ProposedEntry <|-- LogEntry
```

9. Class diagram: transport layer (M1)

```mermaid
classDiagram
  direction TB
  class Envelope {
    +type: MessageType
    +term: number
    +lamport: number
    +senderId: number
    +requestId: string
    +replyTo?: string
    +payload: unknown
  }
  class TransportPort {
    <<interface>>
    +start() Promise~void~
    +send(to, env) void
    +onMessage(handler) void
    +stop() Promise~void~
  }
  class TcpTransport {
    -server: net.Server
    -sockets: Map~number, Socket~
    -reconnectBackoffMs: number
  }
  class InMemoryTransport
  class InMemoryNetwork {
    +register(id, t) void
    +deliver(from, to, env) void
    +partition(groups) void
    +heal() void
  }
  class LengthPrefixCodec {
    <<pure>>
    +encode(env) Buffer
    +decode(chunk) Envelope[]
  }
  class FaultInjector {
    +dropPct: number
    +delayMs: number
    +reachable: Set~number~
    +decide(from, to) number
  }
  class RpcClient {
    +call(to, type, payload, timeoutMs) Promise~Envelope~
    +notify(to, type, payload) void
  }
  class RpcServer {
    +register(type, handler) void
  }
  class ElectionStub {
    +requestVote(to, args) Promise~RequestVoteReply~
  }
  class ReplicationStub {
    +appendEntries(to, args) Promise~AppendEntriesReply~
  }
  class ForwardStub {
    +forward(to, cmd) Promise~ForwardReply~
    +whoIsGM(to) Promise~WhoIsGMReply~
  }
  TransportPort <|.. TcpTransport
  TransportPort <|.. InMemoryTransport
  InMemoryTransport --> InMemoryNetwork
  TcpTransport --> LengthPrefixCodec
  TcpTransport --> FaultInjector
  InMemoryNetwork --> FaultInjector
  RpcClient --> TransportPort
  RpcServer --> TransportPort
  ElectionStub --> RpcClient
  ReplicationStub --> RpcClient
  ForwardStub --> RpcClient
  RpcClient ..> Envelope
```

10. Class diagram: cluster and replication (M2, M3, M4)

```mermaid
classDiagram
  direction TB
  class Role {
    <<enumeration>>
    BACKUP
    CANDIDATE
    GM
  }
  class ClusterConfig {
    +self: NodeInfo
    +peers: NodeInfo[]
    +quorum() number
  }
  class NodeInfo {
    +id: number
    +host: string
    +wsPort: number
    +rpcPort: number
    +adminPort: number
  }
  class MetaStore {
    +currentTerm: number
    +votedFor: number
    +commitOffset: number
    +save() Promise~void~
    +load() Promise~void~
  }
  class ElectionTimer {
    +reset() void
    +stop() void
  }
  class ConsensusModule {
    +role: Role
    +leaderId: number
    +onElectionTimeout() void
    +handleRequestVote(args) RequestVoteReply
    +onHigherTerm(term) void
    +becomeLeader() void
    +checkQuorum() void
  }
  class LogStore {
    +append(entries) Promise~void~
    +get(offset) LogEntry
    +lastOffset() number
    +lastTerm() number
    +termAt(offset) number
    +truncateFrom(offset) Promise~void~
  }
  class ReplicationService {
    -nextOffset: Map~number, number~
    -matchOffset: Map~number, number~
    +commitOffset: number
    +lastApplied: number
    +propose(cmd) Promise~ProposeResult~
    +handleAppendEntries(args) AppendEntriesReply
    -advanceCommit() void
    -applyCommitted() void
  }
  class SnapshotStore {
    +save(s) Promise~void~
    +load() Snapshot
  }
  class Snapshot {
    +lastIncludedOffset: number
    +lastIncludedTerm: number
    +state: GameState
    +stateHash: string
  }
  class RaftActionLog
  ConsensusModule --> Role
  ConsensusModule --> MetaStore
  ConsensusModule --> ElectionTimer
  ConsensusModule --> ClusterConfig
  ConsensusModule --> LogStore
  ClusterConfig *-- NodeInfo
  ReplicationService --> LogStore
  ReplicationService --> ConsensusModule
  ReplicationService --> SnapshotStore
  SnapshotStore ..> Snapshot
  RaftActionLog --> ReplicationService
```

11. Class diagram: game layer (M5, M6, M7)

```mermaid
classDiagram
  direction TB
  class Phase {
    <<enumeration>>
    LOBBY
    NIGHT
    DAY
    ENDED
  }
  class RoleCard {
    <<enumeration>>
    WOLF
    GUARD
    SEER
    VILLAGER
  }
  class GameState {
    +gameId: string
    +phase: Phase
    +round: number
    +seed: number
    +hostId: string
    +players: Map~string, Player~
    +phaseClosed: boolean
    +nightActions: Map~string, NightAction~
    +votes: Map~string, string~
    +lastProtected: string
    +processed: Map~string, ApplyResult~
    +clientSeq: Map~string, number~
    +winner: Team
  }
  class Player {
    +playerId: string
    +name: string
    +tokenHash: string
    +role: RoleCard
    +alive: boolean
  }
  class NightAction {
    +actorId: string
    +kind: NightKind
    +targetId: string
    +offset: number
  }
  class GameStateMachine {
    <<pure>>
    +apply(state, entry) ApplyOutcome
    +hash(state) string
    +initial() GameState
  }
  class ApplyOutcome {
    +state: GameState
    +result: ApplyResult
    +events: DomainEvent[]
  }
  class RoleAssigner {
    <<pure>>
    +assign(playerIds, seed) Map
  }
  class NightResolver {
    <<pure>>
    +resolve(state) NightResult
  }
  class VoteTallier {
    <<pure>>
    +tally(votes) string
  }
  class WinChecker {
    <<pure>>
    +check(players) Team
  }
  class PhaseController {
    -timer: Timeout
    +onCommitted(entry) void
    +onBecameLeader() void
  }
  class LamportClock {
    +tick() number
    +onReceive(remote) number
  }
  GameStateMachine --> GameState
  GameStateMachine --> RoleAssigner
  GameStateMachine --> NightResolver
  GameStateMachine --> VoteTallier
  GameStateMachine --> WinChecker
  GameStateMachine ..> ApplyOutcome
  GameState *-- Player
  GameState *-- NightAction
  GameState --> Phase
  Player --> RoleCard
  PhaseController --> ActionLogPort : proposes
  PhaseController --> GameStateMachine : reads state
```

12. Class diagram: interface layer (M8, M9, Stats)

```mermaid
classDiagram
  direction TB
  class GameGateway {
    <<WebSocketGateway>>
    +handleJoin(socket, msg)
    +handleStart(socket, msg)
    +handleNightAction(socket, msg)
    +handleCastVote(socket, msg)
    +handleResume(socket, msg)
  }
  class TokenService {
    +issue() token
    +verify(playerId, token, state) boolean
  }
  class CommandForwarder {
    +submit(cmd) Promise~ClientAck~
    -waitApplied(offset) Promise~void~
  }
  class EventPublisher {
    -history: DomainEvent[]
    +publish(events) void
    +replayFrom(playerId, lastOffset) DomainEvent[]
  }
  class ForwardHandler {
    +onForward(cmd) Promise~ForwardReply~
  }
  class AdminController {
    <<Controller>>
    +status()
    +kill()
    +pause(seconds)
    +drop(pct)
    +partition(reachable)
    +heal()
  }
  class ClientCli {
    -pendingUnacked: Map
    -seq: number
    -lastOffset: number
    +failover()
  }
  class StatsService {
    +onPrepare(tx) Vote
    +onDecision(tx, d) void
  }
  class TwoPhaseCoordinator {
    +run(result) Promise~void~
    +resumeFromLog() void
  }
  GameGateway --> TokenService
  GameGateway --> CommandForwarder
  GameGateway --> EventPublisher
  CommandForwarder --> ForwardStub
  CommandForwarder --> ActionLogPort
  ForwardHandler --> ActionLogPort
  AdminController --> FaultInjector
  ClientCli ..> GameGateway : Socket.IO
  TwoPhaseCoordinator --> ActionLogPort
  TwoPhaseCoordinator ..> StatsService : RPC
```

13. Entity–relationship diagram

```mermaid
erDiagram
  CLUSTER_MEMBER ||--|| NODE_META : "has"
  CLUSTER_MEMBER ||--o{ LOG_ENTRY : "keeps a copy of"
  CLUSTER_MEMBER ||--o| SNAPSHOT : "keeps"
  LOG_ENTRY }o--|| GAME : "belongs to"
  GAME ||--o{ PLAYER : "has"
  GAME ||--o{ ROUND : "consists of"
  ROUND ||--o{ NIGHT_ACTION : "receives"
  ROUND ||--o| NIGHT_RESULT : "night ends with"
  ROUND ||--o{ VOTE : "receives"
  ROUND ||--o| VOTE_TALLY : "day ends with"
  PLAYER ||--o{ NIGHT_ACTION : "performs"
  PLAYER ||--o{ VOTE : "casts"
  PLAYER ||--o{ PROCESSED_REQUEST : "sends"
  PLAYER ||--|| CLIENT_SEQ : "has"
  LOG_ENTRY ||--o| PROCESSED_REQUEST : "produces"
  GAME ||--o| STATS_TX : "records result (Could)"
  CLUSTER_MEMBER {
    int nodeId PK
    string host
    int wsPort
    int rpcPort
    int adminPort
    string status "alive or suspected, memory only"
  }
  NODE_META {
    int nodeId PK
    int currentTerm "never decreases"
    int votedFor "null or nodeId"
    int commitOffset
  }
  LOG_ENTRY {
    int offset PK
    int term
    string type
    string requestId "unique, nullable"
    string clientId
    int clientSeq
    json payload
    int lamport "observability only"
  }
  SNAPSHOT {
    int lastIncludedOffset
    int lastIncludedTerm
    json state
    string stateHash "sha256"
  }
  GAME {
    string gameId PK
    string phase
    int round
    int seed
    string hostId FK
    string winner
  }
  PLAYER {
    string playerId PK
    string gameId FK
    string name
    string tokenHash
    string role
    bool alive
  }
  ROUND {
    int round PK
    string phase PK
    int startedOffset
    int closedOffset
    int deadlineMs
    string closeReason
  }
  NIGHT_ACTION {
    int offset PK
    string actorId FK
    string kind
    string targetId FK
  }
  NIGHT_RESULT {
    int offset PK
    int round FK
    json deaths
    json seerResult
  }
  VOTE {
    int offset PK
    string voterId FK
    string targetId FK
  }
  VOTE_TALLY {
    int offset PK
    int round FK
    string hanged
    json counts
  }
  PROCESSED_REQUEST {
    string requestId PK
    int offset
    json result
  }
  CLIENT_SEQ {
    string clientId PK
    int maxCommittedSeq
  }
  STATS_TX {
    string txId PK
    string gameId FK
    string decision
  }
```

14. State machine: node role

```mermaid
stateDiagram-v2
  [*] --> Backup : start (load meta + snapshot + replay)
  Backup --> Candidate : election timeout\n(no heartbeat for 1.5–3 s)
  Candidate --> Candidate : timeout, nobody won\n→ term + 1, run again
  Candidate --> GM : votes from ≥ 3 of 5 in the same term
  Candidate --> Backup : AppendEntries from a valid GM\nor a higher term
  GM --> Backup : sees a higher term
  GM --> Backup : check-quorum fails\n(no majority heard for one election timeout)
  state GM {
    state "Waiting for NoOp" as WaitNoOp
    state "Serving" as Serving
    [*] --> WaitNoOp
    WaitNoOp --> Serving : NoOp of own term committed
    Serving --> Serving : propose / replicate / commit
  }
```

15. State machine: game phases

```mermaid
stateDiagram-v2
  [*] --> Lobby
  Lobby --> Lobby : PlayerJoined
  Lobby --> Night : GameStarted{seed}\n+ PhaseStarted{Night, 1}
  state Night {
    [*] --> NightOpen
    NightOpen --> NightOpen : NightAction (replaces same actor)
    NightOpen --> NightClosed : PhaseClosed{all or timeout}
    NightClosed --> [*] : NightResolved{deaths, seerResult}
  }
  state Day {
    [*] --> DayOpen
    DayOpen --> DayOpen : CastVote (replaces same voter)
    DayOpen --> DayClosed : PhaseClosed{all or timeout}
    DayClosed --> [*] : VoteTallied{hanged}
  }
  Night --> Ended : WinChecker finds a winner
  Night --> Day : PhaseStarted{Day, r}
  Day --> Ended : WinChecker finds a winner
  Day --> Night : PhaseStarted{Night, r + 1}
  Ended --> [*] : GameEnded{winner}
```

16. State machine: client connection

```mermaid
stateDiagram-v2
  [*] --> Connecting
  Connecting --> Connected : socket open (node i)
  Connecting --> Connecting : failed → node (i+1) mod 5
  Connected --> Joined : join OK (store playerId, token)
  Joined --> Joined : command → wait ACK, event → lastOffset = offset
  Joined --> Waiting : node reports "waiting for GM"
  Waiting --> Joined : new GM ready, ACK arrives
  Joined --> Reconnecting : socket closed / ping timeout
  Waiting --> Reconnecting : socket closed
  Reconnecting --> Resumed : resume{playerId, token, lastOffset} OK on another node
  Resumed --> Joined : resend unacknowledged requests (same requestId)
  Reconnecting --> Reconnecting : try next node
```

17. Sequence: join, start, receive role

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (An)
  participant N2 as Node 2 (entry node)
  participant GM as GM (node 5)
  participant B as Backups 1, 3, 4
  C->>N2: join {name "An", requestId, clientSeq 1}
  N2->>N2: create playerId p1, 128-bit token, tokenHash
  N2->>GM: Forward(PlayerJoined{p1, "An", tokenHash})
  GM->>GM: append offset 3
  par replicate
    GM->>B: AppendEntries [3]
  and
    GM->>N2: AppendEntries [3]
  end
  B-->>GM: AppendAck {3}
  GM->>GM: majority → commit 3, apply
  GM-->>N2: ForwardReply {offset 3}
  N2->>N2: wait until lastApplied ≥ 3
  N2-->>C: joined {playerId p1, token, offset 3}
  Note over C,B: ... four more players join ...
  C->>N2: start {requestId, clientSeq 2, token}
  N2->>GM: Forward(start)
  GM->>GM: draw seed, append GameStarted{seed} (9) + PhaseStarted{Night,1} (10)
  GM->>B: AppendEntries [9, 10]
  B-->>GM: AppendAck {10}
  Note over N2,B: every node applies RoleAssigner(sortedIds, seed) → same role table
  N2-->>C: player:p1 → {role SEER}
  N2-->>C: game → {PhaseStarted Night 1, offset 10}
```

18. Sequence: normal vote

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (entry node)
  participant GM as GM (node 5, term 1)
  participant B as Backups 1, 3, 4
  C->>N2: castVote {requestId, clientSeq, token, target}
  N2->>N2: verify token
  N2->>GM: Forward(CastVote)
  GM->>GM: dedup requestId and clientSeq, append offset 42, fsync
  GM->>B: AppendEntries {term 1, prev (1,41), [42], commit 41}
  GM->>N2: AppendEntries {term 1, prev (1,41), [42], commit 41}
  B-->>GM: AppendAck {42} (2 nodes)
  GM->>GM: 3 of 5 hold offset 42 → commitOffset = 42, apply
  GM-->>N2: ForwardReply {requestId, offset 42, ok}
  Note over N2: wait for lastApplied ≥ 42 (next heartbeat carries commit 42)
  N2-->>C: ack ok + event VoteCast (offset 42)
```

19. Sequence: night barrier, GM crashes before the result commits

```mermaid
sequenceDiagram
  autonumber
  participant W as Wolf
  participant G as Guard
  participant S as Seer
  participant GW as Entry node
  participant GM5 as Old GM (node 5)
  participant N4 as Node 4 (new GM)
  par sent asynchronously
    W-)GW: nightAction kill(An)
  and
    G-)GW: nightAction protect(An)
  and
    S-)GW: nightAction inspect(Binh)
  end
  GW->>GM5: Forward × 3
  Note over GM5: each action is one entry (offsets 50, 51, 52) committed by quorum.<br/>Their order does not matter: night actions commute
  GM5->>GM5: all 3 roles acted → append PhaseClosed{all} (53), commit
  GM5->>GM5: NightResolver(entries < 53) → append NightResolved (54)
  Note over GM5: crashes before entry 54 reaches a majority
  Note over N4: wins the term-2 election, appends NoOp (54, term 2), commits it
  N4->>N4: onBecameLeader(): PhaseClosed 53 present, no committed NightResolved
  N4->>N4: NightResolver(entries < 53) → same result: An survives
  N4->>N4: append + commit NightResolved (term 2), then PhaseStarted{Day, 1}
  N4-)GW: new commitOffset
  GW-)S: player:Seer → Binh is a villager
  GW-)W: game → "Nobody died last night"
```

20. Sequence: GM crash and election

```mermaid
sequenceDiagram
  autonumber
  participant GM5 as Node 5 (GM, term 1)
  participant N4 as Node 4
  participant N3 as Node 3
  participant N12 as Nodes 1, 2
  GM5-xN4: heartbeat (node 5 crashes)
  Note over N4: random election timeout expires first
  N4->>N4: term = 2, votedFor = 4, fsync meta.json
  N4->>N3: RequestVote {term 2, lastLog (1,42)}
  N4->>N12: RequestVote {term 2, lastLog (1,42)}
  N3->>N3: term 2 > 1, has not voted, candidate log ≥ own → votedFor = 4, fsync
  N3-->>N4: granted
  N12-->>N4: granted
  Note over N4: 4 of 5 votes ≥ 3 → GM of term 2
  N4->>N3: AppendEntries {term 2, prev (1,42), [NoOp 43]}
  N4->>N12: AppendEntries {term 2, prev (1,42), [NoOp 43]}
  N3-->>N4: AppendAck {43}
  N12-->>N4: AppendAck {43}
  Note over N4: NoOp committed → serve the commands entry nodes were holding
```

21. Sequence: duplicate retry across two GMs

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (entry node)
  participant GM5 as Old GM
  participant GM4 as New GM
  C->>N2: castVote {requestId p7-12, seq 12}
  N2->>GM5: Forward
  GM5->>GM5: commit offset 42 on a majority
  GM5-xN2: ForwardReply (GM crashes, reply lost)
  N2->>N2: RPC timeout → hold command, ask WhoIsGM
  Note over GM4: election done, NoOp 43 committed
  N2->>GM4: Forward again with the same requestId p7-12
  GM4->>GM4: processed[p7-12] = offset 42 (rebuilt from the log)
  GM4-->>N2: ForwardReply {offset 42, old result}, nothing appended
  N2-->>C: ack ok
  Note over C,GM4: clientSeq variant: client changed its mind and sent seq 13, which committed.<br/>A late retry of seq 12 with another requestId has seq 12 ≤ 13 → Rejected(STALE)
```

22. Sequence: 2–3 partition and the old GM returns

```mermaid
sequenceDiagram
  autonumber
  participant GM5 as Node 5 (GM, term 1)
  participant N4 as Node 4
  participant N3 as Node 3
  participant N12 as Nodes 1, 2
  Note over GM5,N12: network splits into {4,5} | {1,2,3}
  GM5->>N4: AppendEntries offset 43 (Vote A)
  N4-->>GM5: AppendAck
  Note over GM5: 2 of 5 < 3 → cannot commit.<br/>Check-quorum fails → steps down, clients here see "waiting"
  Note over N3: timeout → Candidate, term 2
  N3->>N12: RequestVote {term 2, lastLog (1,42)}
  N12-->>N3: granted → 3 of 5, N3 is GM of term 2
  N3->>N12: commit NoOp 43, then Vote B at 44
  Note over GM5,N12: network heals
  N3->>N4: AppendEntries {term 2, prev (2,43), [Vote B 44]}
  N4-->>N3: reject: offset 43 on N4 has term 1 (conflictOffset 43)
  N3->>N4: AppendEntries {prev (1,42), [NoOp 43, Vote B 44]}
  N4->>N4: truncate (1,43) Vote A, write the term-2 entries
  Note over GM5: same: sees term 2 → Backup, truncates (1,43), catches up
```

23. Sequence: two candidates in the same term

```mermaid
sequenceDiagram
  autonumber
  participant N3 as Node 3
  participant N4 as Node 4
  participant N1 as Node 1
  participant N2 as Node 2
  Note over N3,N4: GM5 died, N3 and N4 time out almost together
  N3->>N3: term 2, votedFor 3
  N4->>N4: term 2, votedFor 4
  N3->>N1: RequestVote{term 2}
  N4->>N2: RequestVote{term 2}
  N1-->>N3: granted (votedFor = 3)
  N2-->>N4: granted (votedFor = 4)
  N3->>N4: RequestVote{term 2}
  N4-->>N3: reject (already voted for 4 in term 2)
  N4->>N1: RequestVote{term 2}
  N1-->>N4: reject (already voted for 3 in term 2)
  Note over N3,N2: N3 has 2 votes, N4 has 2 votes → nobody reaches 3.<br/>Two GMs in one term are impossible: any two majorities intersect.
  Note over N3: its random timeout fires first → term 3, runs again and wins
```

24. Sequence: client loses its entry node and resumes

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (old entry node)
  participant N3 as Node 3
  participant GM as GM
  C->>N2: castVote {requestId p1-20, seq 20}
  N2-xC: node 2 dies, socket closes
  C->>C: pendingUnacked = {p1-20}, pick the next node
  C->>N3: resume {playerId p1, token, lastOffset 61}
  N3->>N3: sha256(token) == players[p1].tokenHash ?
  N3-->>C: events 62..70 (topic game, player:p1, wolves if a wolf)
  C->>N3: castVote {requestId p1-20, seq 20} (resent)
  N3->>GM: Forward
  GM->>GM: p1-20 already committed → old offset, otherwise append
  GM-->>N3: ForwardReply {offset k}
  N3-->>C: ack ok
```

25. Sequence: node restart, snapshot, replay, catch-up

```mermaid
sequenceDiagram
  autonumber
  participant N1 as Node 1 (just restarted)
  participant D as Node 1 disk
  participant GM as GM (term 3)
  N1->>D: read meta.json {term 2, votedFor 4, commitOffset 60}
  N1->>D: read snapshot.json {lastIncludedOffset 55, stateHash}
  N1->>N1: check snapshot hash, state = snapshot.state
  N1->>D: read log.jsonl, replay 56..60 → lastApplied 60
  N1->>N1: role = Backup, start election timer
  GM->>N1: AppendEntries {term 3, prev (3,75), [76]}
  N1-->>GM: reject, conflictOffset 61 (log ends at 60)
  GM->>N1: AppendEntries {prev (2,60), [61..76], commit 75}
  N1->>D: write 61..76, fsync
  N1-->>GM: AppendAck {76}
  N1->>N1: apply 61..75, stateHash at 75 equals every other node
```

26. Sequence: recording the result with 2PC (Could)

```mermaid
sequenceDiagram
  autonumber
  participant GM as GM (coordinator)
  participant L as Replicated log
  participant ST as Stats service (participant)
  GM->>L: commit GameEnded{winner} + StatsTxPrepare{tx1}
  GM->>ST: PREPARE {tx1, gameResult}
  ST->>ST: write to pending, fsync
  ST-->>GM: VOTE-COMMIT
  GM->>L: commit StatsTxDecision{tx1, COMMIT}
  Note over GM: crashes here
  Note over L: new GM reads the log: tx1 has COMMIT but no StatsTxDone
  L->>ST: (new GM) COMMIT {tx1}
  ST->>ST: pending → committed (idempotent by txId)
  ST-->>L: ACK
  L->>L: commit StatsTxDone{tx1}
```

27. Activity: how the GM handles one write

```mermaid
flowchart TD
  A(["Forward(cmd) reaches a node"]) --> B{"Node is GM<br/>and NoOp committed?"}
  B -- no --> B1["Reply NOT_LEADER + leaderId"] --> B2(["Entry node retries / asks WhoIsGM"])
  B -- yes --> C{"requestId already<br/>in processed?"}
  C -- yes --> C1(["Return old offset and result"])
  C -- no --> D{"requestId waiting<br/>for commit?"}
  D -- yes --> D1(["Attach to the pending promise"])
  D -- no --> E["Append entry with current term, fsync"]
  E --> F["AppendEntries to 4 backups in parallel"]
  F --> G{"matchOffset ≥ k<br/>on ≥ 3 nodes?"}
  G -- not yet --> H{"Still GM?"}
  H -- yes --> F
  H -- no --> H1(["Reply NOT_LEADER, client retries"])
  G -- yes --> I["commitOffset = k, apply up to k"]
  I --> J{"apply returned<br/>Rejected?"}
  J -- yes --> J1(["ForwardReply ok=false, reason, offset k"])
  J -- no --> J2(["ForwardReply ok=true, offset k"])
```

28. Plan: Gantt chart

```mermaid
gantt
  title WolfNet plan, 2 to 12 December 2026
  dateFormat YYYY-MM-DD
  axisFormat %d/%m
  todayMarker off
  section Shared
  Kickoff and contracts            :milestone, m0, 2026-12-02, 0d
  Integrate ActionLogPort          :crit, int1, 2026-12-06, 1d
  Demo rehearsal x3                :crit, demo, 2026-12-11, 1d
  Report and slides                :rep, 2026-12-10, 3d
  Submission                       :milestone, m4, 2026-12-12, 0d
  section Qbao (core cluster)
  QB-01..03 Transport and RPC      :qb1, 2026-12-03, 2d
  QB-04 Meta and log store         :qb4, 2026-12-04, 1d
  QB-05 Term-based election        :qb5, 2026-12-05, 1d
  QB-06 AppendEntries and commit   :qb6, 2026-12-05, 1d
  QB-07 RaftActionLog and Forward  :qb7, 2026-12-06, 1d
  QB-08 Snapshot and restart       :qb8, 2026-12-07, 1d
  QB-09 Cluster tests, invariants  :qb9, 2026-12-07, 2d
  QB-10 Admin watch, log merge     :qb10, 2026-12-09, 1d
  QB-11 Measure AV and CON         :qb11, 2026-12-10, 1d
  section Kras (game, client, demo)
  KR-01 Lamport clock              :kr1, 2026-12-03, 1d
  KR-02..03 Pure game rules        :kr2, 2026-12-03, 3d
  KR-04 Gateway and CLI            :kr4, 2026-12-05, 1d
  KR-05 Forward and publish        :kr5, 2026-12-06, 1d
  KR-06 Dedup, token, resume       :kr6, 2026-12-07, 1d
  KR-07 PhaseController            :kr7, 2026-12-08, 1d
  KR-08 Admin HTTP and Docker      :kr8, 2026-12-09, 1d
  KR-09 Bots and measurements      :kr9, 2026-12-10, 1d
  KR-10 2PC Stats (Could)          :kr10, 2026-12-10, 1d
```
