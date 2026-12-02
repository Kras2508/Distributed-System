/**
 * Composition root của game + gateway + admin — owner: Kras (KR-04, KR-05, KR-08).
 * Nhận Core từ startCore() rồi dựng GameStateMachine, PhaseController, GameGateway, AdminController.
 */
import type { Core } from './core';
import type { ProcessedLookup, StateHashProvider } from '../shared/ports/hooks.port';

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

export function createApp(_nodeId: number): App {
  throw new Error('TODO KR-04/KR-05');
}
