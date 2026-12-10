#!/usr/bin/env node
/**
 * Records the WolfNet demo video (no voice): drives the demo web page (frontend/) in Chromium with Playwright and
 * saves what the browser shows to an .mp4. Scenes follow docs/11 and Table "demo" of the report, with a caption bar
 * at the bottom of the page explaining each step.
 *
 * Needs: the 5-node cluster on Docker (fresh data), the frontend dev server on :5173, ffmpeg. See README.md here.
 *
 *   node record.mjs [--url http://localhost:5173] [--out ../../demo/wolfnet-demo.mp4] [--no-captions] [--headed]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..'); // assignment/
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const URL = arg('url', 'http://localhost:5173');
const OUT = path.resolve(arg('out', path.join(ROOT, 'demo/wolfnet-demo.mp4')));
const CAPTIONS = !process.argv.includes('--no-captions');
const HEADED = process.argv.includes('--headed');
const HOST = process.env.WOLFNET_HOST ?? 'localhost';
const NODES = [1, 2, 3, 4, 5];
const W = 1600;
const H = 900;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);

// ---------- cluster helpers (admin HTTP, straight from Node: no CORS here) ----------
async function status(id) {
  try {
    const r = await fetch(`http://${HOST}:${5000 + id}/status`, { signal: AbortSignal.timeout(800) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
const statuses = async () => (await Promise.all(NODES.map(status))).filter(Boolean);
async function readyGm() {
  const gms = (await statuses()).filter((s) => s.role === 'GM' && s.ready).sort((a, b) => b.term - a.term);
  return gms[0] ?? null;
}
async function waitFor(what, fn, timeoutMs = 30000, everyMs = 300) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(everyMs);
  }
}
/** A ready GM that is not `oldId` (after a kill or a partition). */
const waitNewGm = (oldId, timeoutMs = 20000) =>
  waitFor(`a new GM (old: node ${oldId})`, async () => {
    const g = await readyGm();
    return g && g.nodeId !== oldId ? g : null;
  }, timeoutMs);
/** Every live node has applied the same offset and has the same stateHash. */
const waitConverged = (timeoutMs = 30000) =>
  waitFor('all live nodes on the same offset and stateHash', async () => {
    const s = await statuses();
    if (s.length === 0) return null;
    const ok = s.every((x) => x.lastApplied === s[0].lastApplied && x.stateHash === s[0].stateHash);
    return ok ? s : null;
  }, timeoutMs, 500);
const compose = (...a) => execFileSync('docker', ['compose', ...a], { cwd: ROOT, stdio: 'inherit' });

// ---------- page helpers ----------
let page;
async function caption(text) {
  log('▶', text);
  if (!CAPTIONS) return;
  await page.evaluate((t) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:12px 24px;' +
        'background:rgba(15,23,42,.92);color:#fff;font:600 20px/1.35 system-ui,sans-serif;text-align:center;pointer-events:none';
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
}
const click = (name, exact = false) => page.getByRole('button', { name, exact }).first().click();
const scrollTop = () => page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
const scrollPlayers = () => page.evaluate(() => document.querySelector('.players')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
/** Phase label of the first player card, e.g. "🌙 Đêm 1", "☀️ Ngày 1", "🏁 Kết thúc". */
const phase = async () => ((await page.locator('.phase-name').first().textContent({ timeout: 1000 }).catch(() => '')) ?? '').trim();
async function waitPhase(re, timeoutMs = 70000, nudge = true) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const p = await phase();
    if (re.test(p)) return p;
    if (/Kết thúc/.test(p) && !re.test(p)) return p; // the game ended first
    if (Date.now() > end) throw new Error(`timeout waiting for phase ${re} (now "${p}")`);
    // Bots whose command was lost or retried act again (a new choice just replaces the old one).
    if (nudge) await click('🤖 Mọi người tự hành động').catch(() => {});
    await sleep(2500);
  }
}

// ---------- the demo ----------
async function main() {
  log(`cluster at ${HOST}, page ${URL}, output ${OUT}`);
  const gm0 = await waitFor('a ready GM on a 5-node cluster', async () => ((await statuses()).length === 5 ? readyGm() : null), 60000);
  const fresh = (await statuses()).every((s) => s.lastApplied <= 2);
  if (!fresh) throw new Error('the cluster already has a game in its log: reset it first (README step 2)');

  const videoDir = path.join(HERE, '.video-tmp');
  rmSync(videoDir, { recursive: true, force: true });
  const browser = await chromium.launch({ headless: !HEADED });
  const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: videoDir, size: { width: W, height: H } }, locale: 'vi-VN' });
  page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto(URL);
  await page.addStyleTag({ content: 'html{zoom:.8} body{padding-bottom:70px}' });
  await page.getByText('Cụm 5 node').waitFor();

  try {
    // 1. Cluster + join + start
    await caption(`WolfNet: Ma Sói phân tán trên cụm 5 node (Docker). GM hiện tại: node ${gm0.nodeId}, term ${gm0.term}. Quorum 3/5.`);
    await sleep(5000);
    await caption('1. Sáu người chơi tham gia, mỗi người nối vào một node khác nhau (node cửa ngõ).');
    await click('+ 6 người chơi');
    await waitFor('6 players in the lobby', async () => (await page.getByText('6 người trong phòng').count()) >= 6, 30000);
    await scrollPlayers();
    await sleep(2500);
    await caption('Chủ phòng bắt đầu ván: seed do node cửa ngõ bốc; mỗi người chỉ thấy vai của mình, Sói thấy đồng đội.');
    await click('▶ Chủ phòng bắt đầu ván');
    await waitPhase(/Đêm/, 30000, false);
    await sleep(4000);

    // 2. Night 1 with the GM killed right after it writes PhaseClosed (docs/11 step 4, CON-05)
    let gm = await readyGm();
    await scrollTop();
    await caption(`2. Đặt bẫy: GM (node ${gm.nodeId}) sẽ tự chết ngay sau khi ghi PhaseClosed của đêm 1.`);
    await page.locator('select').first().selectOption('PhaseClosed');
    await click('⏱ Đặt bẫy');
    await sleep(3000);
    await caption('Mọi người hành động đêm. Đủ người → barrier đóng pha → GM ghi PhaseClosed rồi chết.');
    await click('🤖 Mọi người tự hành động');
    const gm2 = await waitNewGm(gm.nodeId, 40000).catch(async () => {
      await click('🤖 Mọi người tự hành động');
      return waitNewGm(gm.nodeId, 40000);
    });
    await caption(`GM mới: node ${gm2.nodeId}, term ${gm2.term}. Nó đọc PhaseClosed trong log và ghi NightResolved đúng một lần.`);
    await sleep(5000);
    await scrollPlayers();
    await caption('Trời sáng: kết quả đêm hiện ở mọi người chơi; Tiên tri thấy kết quả soi riêng.');
    const p2 = await waitPhase(/Ngày|Kết thúc/);
    await sleep(5000);
    const killed = [gm.nodeId];

    if (/Ngày/.test(p2)) {
      // 3. Kill the GM while votes are in flight (docs/11 step 3, AV-01, CON-02)
      gm = await readyGm();
      await scrollTop();
      await caption(`3. Ban ngày: mọi người bỏ phiếu và ngay lúc đó kill GM (node ${gm.nodeId}).`);
      await sleep(2000);
      await click('🤖 Mọi người tự hành động');
      await click('💀 Kill GM');
      killed.push(gm.nodeId);
      const gm3 = await waitNewGm(gm.nodeId);
      await caption(`GM mới: node ${gm3.nodeId}, term ${gm3.term}. Client ở node chết tự đổi node, Resume, gửi lại lệnh cùng requestId: phiếu không mất, không trùng.`);
      await sleep(6000);
      await scrollPlayers();
      await waitPhase(/Đêm|Kết thúc/);
      await sleep(4000);
    }

    // 4. Restart the killed nodes (docs/11 step 6, FT-02)
    await scrollTop();
    await caption(`4. Khởi động lại node ${killed.join(' và ')} (docker compose start): nạp snapshot + log, bắt kịp, stateHash khớp.`);
    await sleep(3000);
    compose('start', ...killed.map((id) => `node-${id}`));
    await waitFor('5 nodes up', async () => (await statuses()).length === 5, 60000);
    await waitConverged(60000);
    await sleep(6000);

    // 5. Partition: GM + one node vs three (docs/11 step 5, CON-03)
    gm = await readyGm();
    await caption(`5. Chia mạng 2 | 3, GM (node ${gm.nodeId}) ở phía 2: phía thiểu số không commit được, phía 3 node bầu GM mới.`);
    await click('✂ Cô lập GM (2 | 3)');
    await click('🤖 Mọi người tự hành động').catch(() => {});
    const gm5 = await waitNewGm(gm.nodeId, 30000);
    await caption(`Phía đa số có GM mới: node ${gm5.nodeId}, term ${gm5.term}. Phía 2 node mất GM (check-quorum).`);
    await sleep(8000);
    await caption('Heal: hai node bị cô lập theo GM mới, cắt entry lạc (nếu có), bắt kịp; stateHash 5 node bằng nhau.');
    await click('🩹 Heal tất cả');
    await waitConverged(40000);
    await sleep(6000);

    // 6. Replicated log, merged by Lamport (docs/11 step 7)
    await caption('6. Log nhân bản: mọi node có cùng entry theo cùng offset; cột "có ở node" cho thấy ai đã nhận.');
    await click('Log nhân bản', true);
    await sleep(6000);
    await page.getByLabel('theo Lamport (gộp log)').check().catch(() => {});
    await caption('Gộp log theo đồng hồ Lamport: một dòng thời gian nhất quán nhân quả cho cả cụm.');
    await sleep(6000);
    await click('Người chơi', true);

    // 7. A rejected command, then play to the end
    if (!/Kết thúc/.test(await phase())) {
      await scrollPlayers();
      const p = await waitPhase(/Ngày|Kết thúc/);
      const dead = page.locator('.player.dead button.act').first();
      if (/Ngày/.test(p)) {
        await page.getByLabel('hiện cả lệnh sai (demo bị reject)').check();
        if (await dead.count()) {
          await caption('7. Người đã chết thử bỏ phiếu: lệnh bị từ chối với lý do NOT_ALIVE (luật game kiểm trong apply, ADR-02).');
          await dead.click();
          await sleep(6000);
        }
        await page.getByLabel('hiện cả lệnh sai (demo bị reject)').uncheck();
      }
    }
    await caption('Chơi tiếp tới hết ván.');
    await waitPhase(/Kết thúc/, 5 * 60000);
    await caption('Ván kết thúc. Ghi kết quả sang Stats service bằng 2PC; stateHash 5 node bằng nhau.');
    await scrollTop();
    await waitConverged(30000).catch(() => {});
    await sleep(8000);
  } catch (e) {
    log('✖ demo step failed:', e.message);
    await caption(`(Dừng: ${e.message})`).catch(() => {});
    await sleep(3000);
    process.exitCode = 1;
  } finally {
    const video = page.video();
    await context.close();
    await browser.close();
    const webm = await video.path();
    mkdirSync(path.dirname(OUT), { recursive: true });
    if (OUT.endsWith('.webm')) renameSync(webm, OUT);
    else {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', '-movflags', '+faststart', OUT], { stdio: 'inherit' });
      rmSync(videoDir, { recursive: true, force: true });
    }
    log(`video: ${OUT}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
