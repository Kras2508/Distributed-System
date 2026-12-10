/**
 * Composition root của game + gateway + admin — owner: Kras (KR-04, KR-05, KR-08).
 * Nhận Core từ startCore() rồi dựng GameNode (apply + PhaseController), CommandForwarder, GameService,
 * và (khi listen) server Socket.IO /game trên wsPort và HTTP admin trên adminPort.
 */
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { type DynamicModule, type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Logger } from 'pino';
import type { Core } from './core';
import { ADMIN_DEPS, AdminController, type AdminDeps } from '../admin/admin.controller';
import { CommittedLog, KillAfterSwitch } from '../admin/committed-log';
import { LamportClock } from '../clock/lamport';
import { createNodeLogger } from '../clock/logger';
import { ClusterConfig } from '../cluster/cluster-config';
import type { PhaseTimers } from '../game/phase-controller';
import { ClusterWatch } from '../gateway/cluster-watch';
import { CommandForwarder, type Clock } from '../gateway/command-forwarder';
import { GameGateway } from '../gateway/game.gateway';
import { GameNode } from '../gateway/game-node';
import { GameService } from '../gateway/game.service';
import { TokenService } from '../gateway/token.service';
import { type StatsClient, TwoPhaseCoordinator } from '../stats/two-phase-coordinator';
import type { ProcessedLookup, StateHashProvider } from '../shared/ports/hooks.port';
import type { EntryType } from '../shared/types/entries';

export interface GameHooks {
  lookupProcessed: ProcessedLookup;
  stateHash: StateHashProvider;
}

/** Tạo trước (để truyền hook vào core), rồi gắn core vào sau. */
export interface App {
  hooks: GameHooks;
  attach(core: Core): Promise<void>;
  stop(): Promise<void>;
}

export interface AppOptions {
  /** Open the Socket.IO and admin ports from the cluster config. Default true (main.ts); tests and the harness pass false. */
  listen?: boolean;
  configPath?: string;
  deadlines?: { NIGHT: number; DAY: number };
  timers?: PhaseTimers;
  clock?: Clock;
  newSeed?: () => number;
  newId?: () => string;
  logger?: Logger;
  /** Called after the GM hands an entry of this type to the log. */
  onProposed?: (type: EntryType) => void;
  /** process.exit by default; admin /fault/kill and kill-after use it. */
  exit?: (code: number) => void;
  /** (Could, KR-10) RPC client to the Stats service; overrides core.stats (tests). The GM records results with 2PC. */
  stats?: StatsClient;
}

/** App plus handles used by integration tests (CT-07..10) and the admin controller. */
export interface WolfApp extends App {
  readonly node: GameNode;
  /** Available after attach(). */
  service: GameService | null;
  /** Available after attach(); the same object the HTTP admin uses. */
  admin: AdminDeps | null;
}

const realTimers: PhaseTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

@Module({})
class GameModule {}

@Module({})
class AdminModule {}

export function createApp(nodeId: number, opts: AppOptions = {}): WolfApp {
  const node = new GameNode();
  let nest: INestApplication | null = null;
  let watch: ClusterWatch | null = null;
  let adminHttp: INestApplication | null = null;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const killSwitch = new KillAfterSwitch(exit);

  const app: WolfApp = {
    node,
    service: null,
    admin: null,
    hooks: { lookupProcessed: node.lookupProcessed, stateHash: node.stateHash },

    async attach(core: Core): Promise<void> {
      const listen = opts.listen ?? true;
      const config = listen || opts.configPath
        ? await ClusterConfig.fromFile(opts.configPath ?? process.env.CLUSTER_CONFIG ?? 'config/cluster.json', nodeId)
        : null;
      const logger = opts.logger ?? createNodeLogger({ nodeId, clock: new LamportClock(), getTerm: () => core.actionLog.roleInfo().term, level: listen ? 'info' : 'silent' });
      const onError = (err: unknown) => logger.warn({ err }, 'game: proposal or snapshot failed');
      const actionLog = killSwitch.wrap(core.actionLog);
      const log = new CommittedLog(() => core.status().lamport);
      actionLog.onCommitted((e) => log.record(e));
      app.admin = {
        status: () => core.status(),
        faults: core.faults,
        log: (from) => log.from(from),
        killAfter: (t) => killSwitch.arm(t),
        exit,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
      };
      await node.attach({
        actionLog,
        snapshots: core.snapshots,
        deadlines: opts.deadlines ?? config?.phaseDeadlineMs ?? { NIGHT: 30000, DAY: 60000 },
        timers: opts.timers ?? realTimers,
        onError,
        onProposed: opts.onProposed,
      });
      const stats = opts.stats ?? core.stats; // core.stats exists when cluster.json has a `stats` entry
      if (stats) new TwoPhaseCoordinator({ actionLog, stats, onError }).attach();
      const forwarder = new CommandForwarder({
        selfId: nodeId,
        actionLog,
        forward: core.forward,
        peers: core.peers,
        applied: node.applied,
        resultOf: node.lookupProcessed,
        clock: opts.clock ?? realClock,
        rpcTimeoutMs: config?.rpcTimeoutMs,
      });
      app.service = new GameService({
        nodeId,
        node,
        forwarder,
        tokens: new TokenService(),
        newId: opts.newId ?? (() => randomUUID()),
        newSeed: opts.newSeed ?? (() => randomInt(0, 2 ** 31 - 1)),
      });
      if (!config || !listen) return;

      const module: DynamicModule = { module: GameModule, providers: [{ provide: GameService, useValue: app.service }, GameGateway] };
      nest = await NestFactory.create(module, { logger: false });
      nest.useWebSocketAdapter(new IoAdapter(nest));
      await nest.listen(config.self.wsPort, '0.0.0.0');
      const gateway = nest.get(GameGateway);
      node.publisher.onEvent((e) => gateway.broadcast(e));
      watch = new ClusterWatch((s) => gateway.clusterStatus(s), realTimers);
      watch.attach(core.actionLog);

      const adminModule: DynamicModule = { module: AdminModule, controllers: [AdminController], providers: [{ provide: ADMIN_DEPS, useValue: app.admin }] };
      adminHttp = await NestFactory.create(adminModule, { logger: false });
      await adminHttp.listen(config.self.adminPort, '0.0.0.0');
      logger.info({ wsPort: config.self.wsPort, adminPort: config.self.adminPort }, 'game gateway and admin listening');
    },

    async stop(): Promise<void> {
      node.stop();
      watch?.stop();
      await nest?.close();
      await adminHttp?.close();
    },
  };
  return app;
}
