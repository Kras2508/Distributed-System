import { createHash } from 'node:crypto';
import type { GameState } from './game-state';

/**
 * Serializes any supported value (primitives, arrays, plain objects, Map, Set)
 * into a deterministic canonical JSON string:
 *  - object keys sorted lexicographically (undefined properties omitted);
 *  - Map entries converted to an array sorted by canonical key string;
 *  - Set elements converted to an array sorted by canonical element string.
 * Independent of property / Map / Set insertion order (docs/05 §5.4, FR-M7-03).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Non-finite number cannot be canonically serialized: ${value}`);
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (value instanceof Map || Object.prototype.toString.call(value) === '[object Map]') {
    const entries = [...(value as Map<unknown, unknown>).entries()]
      .map(([k, v]) => [canonicalJson(k), canonicalJson(v)] as const)
      .sort(([a], [b]) => compareLex(a, b));
    return `{"__type":"Map","entries":[${entries.map(([k, v]) => `[${k},${v}]`).join(',')}]}`;
  }
  if (value instanceof Set || Object.prototype.toString.call(value) === '[object Set]') {
    const items = [...(value as Set<unknown>).values()].map((item) => canonicalJson(item)).sort(compareLex);
    return `{"__type":"Set","values":[${items.join(',')}]}`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(compareLex);
    const body = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',');
    return `{${body}}`;
  }
  throw new TypeError(`Unsupported value type for canonicalJson: ${typeof value}`);
}

/** Computes the deterministic SHA-256 hex digest of a GameState (NFR-CON-04, FR-M7-03). */
export function hashState(state: GameState): string {
  return createHash('sha256').update(canonicalJson(state), 'utf8').digest('hex');
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
