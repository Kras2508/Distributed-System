import { createInitialGameState, type DomainEvent, type GameState } from '../../../src/game/game-state';
import { EventPublisher } from '../../../src/gateway/event-publisher';
import type { RoleCard } from '../../../src/shared/types/entries';

function state(roles: Record<string, RoleCard>): GameState {
  const s = createInitialGameState();
  for (const [id, role] of Object.entries(roles)) {
    s.players.set(id, { playerId: id, name: id, tokenHash: 'h', role, alive: true, joinedOffset: 1 });
  }
  return s;
}

const S = state({ w: 'WOLF', x: 'VILLAGER', y: 'SEER' });
const ev = (offset: number, topic: DomainEvent['topic'], name = 'E'): DomainEvent => ({ offset, topic, name, data: {} });

describe('UT-M8-01 EventPublisher visibility', () => {
  it('UT-M8-01 player:X events never reach Y; wolves events reach only wolves; game reaches everyone', () => {
    const pub = new EventPublisher();
    const seen: DomainEvent[] = [];
    pub.onEvent((e) => seen.push(e));
    pub.publish([ev(1, 'game'), ev(2, 'player:x', 'RoleAssigned'), ev(3, 'wolves', 'WolfTeam'), ev(4, 'player:y', 'SeerResult')]);
    expect(seen.map((e) => e.offset)).toEqual([1, 2, 3, 4]);
    expect(pub.replayFrom(S, 'y', 0).map((e) => e.offset)).toEqual([1, 4]);
    expect(pub.replayFrom(S, 'x', 0).map((e) => e.offset)).toEqual([1, 2]);
    expect(pub.replayFrom(S, 'w', 0).map((e) => e.offset)).toEqual([1, 3]);
    expect(pub.replayFrom(S, 'stranger', 0).map((e) => e.offset)).toEqual([1]);
  });

  it('UT-M8-01 a player only joins the wolves room when their applied role is WOLF', () => {
    const pub = new EventPublisher();
    expect(pub.roomsFor(S, 'w')).toEqual(['game', 'player:w', 'wolves']);
    expect(pub.roomsFor(S, 'x')).toEqual(['game', 'player:x']);
  });
});

describe('UT-M8-03 Resume replay', () => {
  it('UT-M8-03 replayFrom returns only events after lastOffset, in order', () => {
    const pub = new EventPublisher();
    pub.publish([ev(3, 'game'), ev(5, 'game'), ev(5, 'player:x'), ev(9, 'game')]);
    expect(pub.replayFrom(S, 'x', 5).map((e) => e.offset)).toEqual([9]);
    expect(pub.replayFrom(S, 'x', 4).map((e) => `${e.offset}:${e.topic}`)).toEqual(['5:game', '5:player:x', '9:game']);
  });

  it('UT-M8-03 publishing out of offset order is refused (history must follow the log)', () => {
    const pub = new EventPublisher();
    pub.publish([ev(7, 'game')]);
    expect(() => pub.publish([ev(6, 'game')])).toThrow(RangeError);
  });
});
