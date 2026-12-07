import type { DomainEvent, GameState } from '../game/game-state';
import type { PlayerId } from '../shared/types/entries';

/** Where published events go (Socket.IO rooms in production, an array in tests). */
export type EventSink = (event: DomainEvent) => void;

/**
 * Keeps the per-node event history and decides who may see what (KR-04b, KR-06b, FR-M8-04, FR-M8-06, NFR-SEC-01):
 *  - topic `game`: everyone;
 *  - topic `player:<id>`: only that player;
 *  - topic `wolves`: only players whose role is WOLF in the applied state.
 * History is rebuilt from the committed log on every node, so Resume works on any node (docs/05 EVENT_HISTORY).
 */
export class EventPublisher {
  private readonly history: DomainEvent[] = [];
  private readonly sinks: EventSink[] = [];

  onEvent(sink: EventSink): void {
    this.sinks.push(sink);
  }

  publish(events: readonly DomainEvent[]): void {
    for (const e of events) {
      if (this.history.length > 0 && e.offset < this.history[this.history.length - 1].offset) {
        throw new RangeError(`Events must be published in offset order: ${e.offset} after ${this.history[this.history.length - 1].offset}`);
      }
      this.history.push(e);
      for (const sink of this.sinks) sink(e);
    }
  }

  /** Events with offset > lastOffset that `playerId` is allowed to see, in offset order (Resume). */
  replayFrom(state: GameState, playerId: PlayerId, lastOffset: number): DomainEvent[] {
    return this.history.filter((e) => e.offset > lastOffset && this.canSee(state, playerId, e));
  }

  canSee(state: GameState, playerId: PlayerId, event: DomainEvent): boolean {
    if (event.topic === 'game') return true;
    if (event.topic === 'wolves') return state.players.get(playerId)?.role === 'WOLF';
    return event.topic === `player:${playerId}`;
  }

  /** Rooms a connected player must join (docs/08 §8.2). */
  roomsFor(state: GameState, playerId: PlayerId): string[] {
    const rooms = ['game', `player:${playerId}`];
    if (state.players.get(playerId)?.role === 'WOLF') rooms.push('wolves');
    return rooms;
  }
}
