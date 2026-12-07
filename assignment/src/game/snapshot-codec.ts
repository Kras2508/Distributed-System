import type { GameState } from './game-state';
import { canonicalJson, hashState } from './hash';

/**
 * GameState ⇄ snapshot string (KR-07e, FR-M4-05). The snapshot `state` is the canonical JSON string that
 * hashState() hashes, so SnapshotStore can check sha256(state) === stateHash without knowing the game format.
 * Map and Set are written as {"__type":"Map","entries":[...]} / {"__type":"Set","values":[...]} (hash.ts) and
 * restored here; GameState never contains a plain object with a "__type" key, so the encoding is unambiguous.
 */
export function encodeState(state: GameState): { state: string; stateHash: string } {
  return { state: canonicalJson(state), stateHash: hashState(state) };
}

export function decodeState(json: string): GameState {
  return JSON.parse(json, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = value as { __type?: unknown; entries?: unknown; values?: unknown };
      if (v.__type === 'Map' && Array.isArray(v.entries)) return new Map(v.entries as [unknown, unknown][]);
      if (v.__type === 'Set' && Array.isArray(v.values)) return new Set(v.values);
    }
    return value;
  }) as GameState;
}
