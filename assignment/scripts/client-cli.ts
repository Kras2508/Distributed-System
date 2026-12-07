/**
 * WolfNet terminal client (KR-04d, KR-06c). Owner: Kras.
 *   npm run client -- <name> [ws://host:3001,ws://host:3002,...]   (or WOLFNET_NODES env)
 * Commands: join <name> | start | kill|protect|inspect <name> | vote <name> | state | quit
 * Session (playerId, token, lastOffset, pending) lives in ~/.wolfnet-<name>.json. On disconnect or ack timeout the
 * client moves to the next node, sends Resume, and resends the pending command with the same requestId.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { io, type Socket } from 'socket.io-client';
import { ClientSession, type SavedSession, type SessionStore, type Transport, type WireEvent } from './client-session';

const ACK_TIMEOUT_MS = 6000;
const C = { dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', magenta: '\x1b[35m', reset: '\x1b[0m' };

const fileStore: SessionStore = {
  load: (name) => {
    const f = join(homedir(), `.wolfnet-${name}.json`);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as SavedSession) : null;
  },
  save: (s) => writeFileSync(join(homedir(), `.wolfnet-${s.name}.json`), JSON.stringify(s, null, 2)),
};

const [name, nodeArg] = process.argv.slice(2);
if (!name) {
  console.error('usage: npm run client -- <name> [ws://host:3001,...]');
  process.exit(1);
}
const nodes = (nodeArg ?? process.env.WOLFNET_NODES ?? [1, 2, 3, 4, 5].map((i) => `http://localhost:300${i}`).join(','))
  .split(',')
  .map((u) => `${u.trim()}/game`);

const session = new ClientSession(name, fileStore);
let nodeIdx = 0;
let socket: Socket | null = null;
let names = new Map<string, string>();

const color = (e: WireEvent) =>
  e.topic === 'wolves' ? C.red : e.topic.startsWith('player:') ? C.magenta : e.name === 'ClusterStatus' ? C.yellow : C.blue;
const show = (e: WireEvent) => console.log(`${color(e)}[${e.offset}] ${e.name}${C.reset} ${JSON.stringify(e.data)}`);
const info = (msg: string) => console.log(`${C.dim}${msg}${C.reset}`);

const transport: Transport = {
  request: (event, payload) =>
    new Promise((resolve, reject) => {
      if (!socket?.connected) return reject(new Error('not connected'));
      socket.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err: Error | null, ack: Record<string, unknown>) =>
        err ? reject(err) : resolve(ack),
      );
    }),
};

function nextNode(): void {
  nodeIdx = (nodeIdx + 1) % nodes.length;
  connect();
}

async function send(): Promise<void> {
  try {
    const ack = await session.flush(transport);
    if (ack) console.log(ack.ok ? `${C.green}ok${C.reset} ${JSON.stringify(ack)}` : `${C.red}${ack.reason}${C.reset}`);
  } catch (err) {
    info(`${(err as Error).message} from ${nodes[nodeIdx]}, switching node (pending kept)`);
    socket?.disconnect(); // the disconnect handler moves on to the next node
  }
}

async function refreshNames(): Promise<void> {
  if (!session.joined) return;
  const view = await transport.request('state', session.auth());
  if (view.ok) names = new Map((view.players as { playerId: string; name: string }[]).map((p) => [p.name.toLowerCase(), p.playerId]));
}

function connect(): void {
  const url = nodes[nodeIdx];
  info(`connecting ${url}`);
  socket = io(url, { reconnection: false, transports: ['websocket'], timeout: 2000 });
  socket.on('event', (e: WireEvent) => {
    if (session.accept(e)) show(e);
  });
  socket.on('connect', async () => {
    info(`connected ${url}`);
    try {
      const r = await session.resume(transport);
      if (!r.ok) info(`resume refused: ${r.reason}`);
      r.missed.forEach(show);
      await refreshNames().catch(() => undefined);
      await send();
    } catch {
      socket?.disconnect();
    }
  });
  socket.on('connect_error', () => setTimeout(nextNode, 200));
  socket.on('disconnect', () => setTimeout(nextNode, 200));
}

const rl = createInterface({ input: process.stdin, prompt: `${name}> ` });
rl.on('line', async (line) => {
  const cmd = line.trim();
  if (cmd === 'quit') process.exit(0);
  if (cmd === 'state') {
    try {
      console.log(JSON.stringify(await transport.request('state', session.auth()), null, 2));
      await refreshNames();
    } catch {
      info('not connected');
    }
  } else if (cmd) {
    await refreshNames().catch(() => undefined);
    const r = session.command(cmd, (n) => names.get(n.toLowerCase()) ?? null);
    if (typeof r === 'string') console.log(`${C.yellow}${r}${C.reset}`);
    else await send();
  }
  rl.prompt();
});
connect();
rl.prompt();
