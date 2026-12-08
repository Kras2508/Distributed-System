/** The list of player panels on this page (kept in localStorage so a reload resumes every player). */
import { useSyncExternalStore } from 'react';
import { NODE_IDS } from './api';
import { PlayerClient, type PlayerSnapshot } from './player';

interface Entry {
  key: string;
  name: string;
  nodeId: number;
}

const LIST_KEY = 'wolfnet-players';
const clients = new Map<string, PlayerClient>();
let entries: Entry[] = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]') as Entry[];
const listeners = new Set<() => void>();

function save(next: Entry[]): void {
  entries = next;
  localStorage.setItem(LIST_KEY, JSON.stringify(entries));
  listeners.forEach((fn) => fn());
}

export function client(key: string): PlayerClient {
  let c = clients.get(key);
  if (!c) {
    const e = entries.find((x) => x.key === key)!;
    c = new PlayerClient(key, e.name, e.nodeId);
    clients.set(key, c);
  }
  return c;
}

export const players = {
  list: (): Entry[] => entries,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** Adds a player on the given node (default: round-robin, so players use different entry nodes). */
  add(name: string, nodeId?: number, autoJoin = true): void {
    const key = `wolfnet-player-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const node = nodeId ?? NODE_IDS[entries.length % NODE_IDS.length];
    save([...entries, { key, name, nodeId: node }]);
    if (autoJoin) client(key).join();
  },
  remove(key: string): void {
    clients.get(key)?.destroy();
    clients.delete(key);
    save(entries.filter((e) => e.key !== key));
  },
  clear(): void {
    for (const e of entries) players.remove(e.key);
  },
  all: (): PlayerClient[] => entries.map((e) => client(e.key)),
};

export function usePlayers(): Entry[] {
  return useSyncExternalStore(players.subscribe, players.list);
}

export function usePlayer(c: PlayerClient): PlayerSnapshot {
  return useSyncExternalStore(c.subscribe, c.getSnapshot);
}
