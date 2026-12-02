# 04. Class diagram

Chia 5 hình theo tầng để mỗi hình đọc được. Tên lớp khớp với file trong `src/`.
Ký hiệu: `<<interface>>` là TypeScript interface; `<<pure>>` là hàm/lớp không có side effect.

## 4.1 Hợp đồng chung giữa hai người (Qbao ↔ Kras)

```mermaid
classDiagram
  direction LR
  class ActionLogPort {
    <<interface>>
    +propose(cmd: ProposedEntry) Promise~ProposeResult~
    +onCommitted(handler: (e: LogEntry) => void) void
    +onRoleChanged(handler: (r: RoleInfo) => void) void
    +lastApplied() number
    +isLeader() boolean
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
    +type: EntryType
    +requestId?: string
    +clientId?: string
    +clientSeq?: number
    +payload: EntryPayload
  }
  class ProposeResult {
    +offset: number
    +term: number
  }
  class RoleInfo {
    +role: Role
    +term: number
    +leaderId: number | null
  }
  class RaftActionLog
  class FakeActionLog {
    +committed: LogEntry[]
  }
  ActionLogPort <|.. RaftActionLog : Qbao
  ActionLogPort <|.. FakeActionLog : Kras (test)
  ActionLogPort ..> ProposedEntry
  ActionLogPort ..> LogEntry
  ActionLogPort ..> ProposeResult
  ActionLogPort ..> RoleInfo
  ProposedEntry <|-- LogEntry
```

## 4.2 Tầng Transport (M1) — Qbao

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
    +send(to: number, env: Envelope) void
    +onMessage(h: (from: number, env: Envelope) => void) void
    +stop() Promise~void~
  }
  class TcpTransport {
    -servers: net.Server
    -sockets: Map~number, net.Socket~
    -reconnectBackoffMs: number
  }
  class InMemoryTransport {
    -bus: InMemoryNetwork
  }
  class InMemoryNetwork {
    +register(id, t) void
    +deliver(from, to, env) void
    +partition(groups: number[][]) void
    +heal() void
  }
  class LengthPrefixCodec {
    <<pure>>
    +encode(env) Buffer
    +decode(chunk: Buffer) Envelope[]
  }
  class FaultInjector {
    +dropRate: number
    +delayMs: number
    +blocked: Set~number~
    +paused: boolean
    +shouldDeliver(from, to) boolean
  }
  class RpcClient {
    +call(to, type, payload, timeoutMs) Promise~Envelope~
    +notify(to, type, payload) void
    -pending: Map~string, Deferred~
  }
  class RpcServer {
    +register(type, handler) void
    -dispatch(from, env) void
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

## 4.3 Tầng Cluster + Replication (M2, M3, M4) — Qbao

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
    +votedFor: number | null
    +commitOffset: number
    +save() Promise~void~
    +load() Promise~void~
  }
  class ElectionTimer {
    +reset() void
    +stop() void
    -randomTimeout() number
  }
  class ConsensusModule {
    +role: Role
    +leaderId: number | null
    -votesGranted: Set~number~
    +onElectionTimeout() void
    +handleRequestVote(args) Promise~RequestVoteReply~
    +onHigherTerm(term) void
    +becomeLeader() void
    +checkQuorum() void
  }
  class LogStore {
    +append(entries: LogEntry[]) Promise~void~
    +get(offset) LogEntry | undefined
    +lastOffset() number
    +lastTerm() number
    +termAt(offset) number
    +truncateFrom(offset) Promise~void~
    +slice(from, to) LogEntry[]
  }
  class ReplicationService {
    -nextOffset: Map~number, number~
    -matchOffset: Map~number, number~
    +commitOffset: number
    +lastApplied: number
    +propose(cmd) Promise~ProposeResult~
    +handleAppendEntries(args) Promise~AppendEntriesReply~
    -replicateTo(peer) void
    -advanceCommit() void
    -applyCommitted() void
  }
  class SnapshotStore {
    +save(s: Snapshot) Promise~void~
    +load() Promise~Snapshot | null~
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
  ConsensusModule --> LogStore : lastLogTerm/Offset
  ConsensusModule --> ElectionStub
  ClusterConfig *-- NodeInfo
  ReplicationService --> LogStore
  ReplicationService --> ConsensusModule
  ReplicationService --> ReplicationStub
  ReplicationService --> SnapshotStore
  SnapshotStore ..> Snapshot
  RaftActionLog --> ReplicationService
  RaftActionLog ..|> ActionLogPort
```

## 4.4 Tầng Game (M5, M6, M7) — Kras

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
    +seed: number | null
    +hostId: string | null
    +players: Map~string, Player~
    +phaseOpenedAt: number
    +phaseClosed: boolean
    +nightActions: Map~string, NightAction~
    +votes: Map~string, string~
    +lastProtected: string | null
    +processed: Map~string, ApplyResult~
    +clientSeq: Map~string, number~
    +winner: Team | null
  }
  class Player {
    +playerId: string
    +name: string
    +tokenHash: string
    +role: RoleCard | null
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
  class ApplyResult {
    +ok: boolean
    +offset: number
    +reason?: RejectReason
  }
  class DomainEvent {
    +topic: Topic
    +name: string
    +data: unknown
    +offset: number
  }
  class RoleAssigner {
    <<pure>>
    +assign(playerIds, seed) Map~string, RoleCard~
  }
  class NightResolver {
    <<pure>>
    +resolve(state) NightResult
  }
  class VoteTallier {
    <<pure>>
    +tally(votes) string | null
  }
  class WinChecker {
    <<pure>>
    +check(players) winner
  }
  class PhaseController {
    -timer: Timeout
    +onCommitted(entry) void
    +onBecameLeader() void
    -maybeClosePhase() void
    -resolveAndPropose() void
  }
  class LamportClock {
    +tick() number
    +onReceive(remote) number
    +now() number
  }
  class VectorClock {
    +tick() Vec
    +merge(remote) Vec
    +compare(a, b) Ordering
  }
  GameStateMachine --> GameState
  GameStateMachine --> RoleAssigner
  GameStateMachine --> NightResolver
  GameStateMachine --> VoteTallier
  GameStateMachine --> WinChecker
  GameStateMachine ..> ApplyOutcome
  ApplyOutcome *-- ApplyResult
  ApplyOutcome *-- DomainEvent
  GameState *-- Player
  GameState *-- NightAction
  GameState --> Phase
  Player --> RoleCard
  PhaseController --> ActionLogPort : propose(PhaseClosed / NightResolved / ...)
  PhaseController --> GameStateMachine : reads state
```

## 4.5 Tầng Interface (M8, M9, Stats) — Kras

```mermaid
classDiagram
  direction TB
  class GameGateway {
    <<NestJS WebSocketGateway>>
    +handleJoin(socket, msg)
    +handleStart(socket, msg)
    +handleNightAction(socket, msg)
    +handleCastVote(socket, msg)
    +handleResume(socket, msg)
  }
  class TokenService {
    +issue() token, hash
    +verify(playerId, token, state) boolean
  }
  class CommandForwarder {
    +submit(cmd) Promise~ClientAck~
    -toLeaderOrHold(cmd) Promise~ProposeResult~
    -waitApplied(offset) Promise~void~
  }
  class EventPublisher {
    -history: DomainEvent[]
    +publish(events) void
    +replayFrom(playerId, lastOffset) DomainEvent[]
    -canSee(playerId, event) boolean
  }
  class ForwardHandler {
    +onForward(cmd) Promise~ForwardReply~
  }
  class AdminController {
    <<NestJS Controller>>
    +GET status()
    +POST kill()
    +POST pause(seconds)
    +POST drop(pct)
    +POST delay(ms)
    +POST partition(groups)
    +POST heal()
    +GET log(from)
  }
  class ClientCli {
    -nodes: NodeInfo[]
    -pendingUnacked: Map~string, Command~
    -seq: number
    -lastOffset: number
    +connect(nodeIdx)
    +failover()
  }
  class StatsService {
    +onPrepare(tx) Vote
    +onDecision(tx, d) void
  }
  class TwoPhaseCoordinator {
    +run(gameResult) Promise~void~
    +resumeFromLog() void
  }
  GameGateway --> TokenService
  GameGateway --> CommandForwarder
  GameGateway --> EventPublisher
  CommandForwarder --> ForwardStub
  CommandForwarder --> ActionLogPort
  ForwardHandler --> ActionLogPort
  AdminController --> FaultInjector
  AdminController --> ConsensusModule
  ClientCli ..> GameGateway : Socket.IO
  TwoPhaseCoordinator --> ActionLogPort
  TwoPhaseCoordinator ..> StatsService : RPC
```
