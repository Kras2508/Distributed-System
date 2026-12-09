/**
 * Seeded bot players for the demo and for load (KR-09a, FR-M9-05). Owner: Kras.
 *   npm run bots -- <count> [--seed 42] [--retry 0.3] [--start] [--nodes http://h:3001,...] [--prefix Bot] [--quiet]
 * Bots join the room (bot i on node i mod the number of nodes), act on every phase and exit when the game ends. With --start the host
 * bot starts the game (when all players are bots); otherwise a human host starts it (docs/11: `npm run bots -- 3`).
 * --retry p resends an acked command with the same requestId with probability p (NFR-CON-02 duplicates).
 * The seed is printed: it fixes every bot choice (targets, delays, retries); the network still orders the events.
 */
import { playGame, urlsFrom } from './bot-game';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const count = Number(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 6);
  const seed = Number(arg('seed') ?? Math.floor(Math.random() * 1e6));
  const retryPct = Number(arg('retry') ?? 0);
  const quiet = process.argv.includes('--quiet');
  const urls = urlsFrom(arg('nodes'));
  console.log(`bots: ${count}, seed ${seed}, retry ${retryPct * 100}%, nodes ${urls.length}`);
  let acks = 0;
  let rejected = 0;
  const res = await playGame({
    urls,
    count,
    seed,
    retryPct,
    start: process.argv.includes('--start'),
    namePrefix: arg('prefix') ?? 'Bot',
    log: quiet ? undefined : (m) => console.log(`  ${m}`),
    onAck: (event, ms, ack, dup) => {
      acks += 1;
      if (!ack.ok) rejected += 1;
      if (!quiet) console.log(`  ${dup ? 'dup ' : ''}${event} ${ack.ok ? `ok @${String(ack.offset)}` : String(ack.reason)} ${ms} ms`);
    },
    onEvent: (b, e) => {
      if (!quiet && b.name.endsWith('1') && ['PhaseStarted', 'NightResult', 'VoteTallied', 'GameEnded'].includes(e.name)) {
        console.log(`[${e.offset}] ${e.name} ${JSON.stringify(e.data)}`);
      }
    },
  });
  const dups = res.bots.reduce((n, b) => n + b.duplicatesSent, 0);
  console.log(`${res.ended ? 'game ended' : 'timed out'}: winner ${res.winner ?? '-'}; acks ${acks} (${rejected} rejected), duplicates sent ${dups}; seed ${seed}`);
  res.bots.forEach((b) => b.close());
  process.exit(res.ended ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
