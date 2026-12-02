import { LamportClock } from '../../src/clock/lamport';
import { assignRoles } from '../../src/game/role-assigner';

describe('KR-01 LamportClock', () => {
  it('UT-M5-01 tick tăng dần', () => {
    const c = new LamportClock();
    expect(c.tick()).toBe(1);
    expect(c.tick()).toBe(2);
  });
});

describe('KR-02 assignRoles', () => {
  it('đủ số vai', () => {
    const roles = assignRoles(['a', 'b', 'c', 'd', 'e', 'f'], 42);
    expect([...roles.values()].filter((r) => r === 'WOLF')).toHaveLength(1);
  });
});
