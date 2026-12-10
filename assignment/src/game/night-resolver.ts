import type { EntryPayloads } from '../shared/types/entries';
import type { GameState, NightActionRecord } from './game-state';

/**
 * Pure night resolution (KR-03a, FR-M6-03, P6): reads only the night actions applied before PhaseClosed.
 *  - several wolves disagree → the kill with the highest offset wins (docs/01 §1.2, ADR-12);
 *  - the victim dies unless the guard protected them;
 *  - the seer learns whether the target is a wolf.
 * Order of `nightActions` does not matter: the result depends only on offsets (actions commute).
 */
export class NightResolver {
  resolve(state: GameState): EntryPayloads['NightResolved'] {
    const actions = [...state.nightActions.values()].filter((a) => state.players.get(a.actorId)?.alive === true);
    const kill = latest(actions.filter((a) => a.kind === 'kill'));
    const protect = latest(actions.filter((a) => a.kind === 'protect'));
    const inspect = latest(actions.filter((a) => a.kind === 'inspect'));
    const victim = kill && kill.targetId !== protect?.targetId ? kill.targetId : null;
    const seerResult = inspect
      ? { seerId: inspect.actorId, targetId: inspect.targetId, isWolf: state.players.get(inspect.targetId)?.role === 'WOLF' }
      : null;
    return { round: state.round, deaths: victim ? [victim] : [], seerResult };
  }
}

function latest(actions: NightActionRecord[]): NightActionRecord | undefined {
  return actions.reduce<NightActionRecord | undefined>((best, a) => (!best || a.offset > best.offset ? a : best), undefined);
}
