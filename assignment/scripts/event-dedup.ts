/**
 * Duplicate filter for pushed events, shared by the CLI (ClientSession.accept) and the web UI (frontend/src/player.ts).
 * One entry can produce several events with the SAME offset (GameStarted → RoleAssigned + WolfTeam,
 * NightResolved → NightResult + SeerResult), so an event at the last offset is new unless that topic/name was
 * already seen there. A last offset restored from storage counts as fully seen (Resume only sends offset > it).
 * Pure: no Node or DOM APIs (the browser bundle imports it too). Tested by UT-M8-03.
 */
export interface DedupEvent {
  offset: number;
  topic: string;
  name: string;
}

export class EventDedup {
  /** Events accepted at `lastOffset` since construction; null = lastOffset was restored (fully seen). */
  private seenAtLast: Set<string> | null = null;

  constructor(public lastOffset = 0) {}

  /** true if the event is new (and records it); ClusterStatus-like events with a negative offset are always new. */
  accept(e: DedupEvent): boolean {
    if (e.offset < 0) return true;
    const key = `${e.topic}/${e.name}`;
    if (e.offset < this.lastOffset) return false;
    if (e.offset === this.lastOffset) {
      if (!this.seenAtLast || this.seenAtLast.has(key)) return false;
      this.seenAtLast.add(key);
      return true;
    }
    this.lastOffset = e.offset;
    this.seenAtLast = new Set([key]);
    return true;
  }
}
