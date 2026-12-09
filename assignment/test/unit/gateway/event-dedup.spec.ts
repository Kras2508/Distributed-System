/** UT-M8-03 (web client): the browser's duplicate filter keeps every event of one entry. Owner: Kras. */
import { EventDedup } from '../../../scripts/event-dedup';

describe('UT-M8-03 web client event dedup', () => {
  it('UT-M8-03 web: several events of one entry share an offset and are all accepted once', () => {
    const d = new EventDedup(3);
    expect(d.accept({ offset: 9, topic: 'player:p', name: 'RoleAssigned' })).toBe(true);
    expect(d.accept({ offset: 9, topic: 'wolves', name: 'WolfTeam' })).toBe(true);
    expect(d.accept({ offset: 9, topic: 'wolves', name: 'WolfTeam' })).toBe(false);
    expect(d.accept({ offset: 12, topic: 'game', name: 'NightResult' })).toBe(true);
    expect(d.accept({ offset: 12, topic: 'player:p', name: 'SeerResult' })).toBe(true);
    expect(d.lastOffset).toBe(12);
  });

  it('UT-M8-03 web: older offsets and a restored lastOffset are duplicates; ClusterStatus (offset -1) always passes', () => {
    const d = new EventDedup(5);
    expect(d.accept({ offset: 5, topic: 'game', name: 'PhaseStarted' })).toBe(false);
    expect(d.accept({ offset: 4, topic: 'game', name: 'PlayerJoined' })).toBe(false);
    expect(d.accept({ offset: -1, topic: 'game', name: 'ClusterStatus' })).toBe(true);
    expect(d.accept({ offset: -1, topic: 'game', name: 'ClusterStatus' })).toBe(true);
    expect(d.accept({ offset: 6, topic: 'game', name: 'VoteCast' })).toBe(true);
    expect(d.lastOffset).toBe(6);
  });
});
