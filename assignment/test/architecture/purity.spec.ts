/**
 * AT-P: luật game phải là hàm tất định của (log, seed) — giả định A7, FR-M7-03, checklist #9.
 * Mọi node replay cùng log phải ra cùng state; một lời gọi Math.random() là đủ làm lệch hash giữa các node.
 */
import * as path from 'node:path';
import { SRC, codeWithoutComments, listTs, rel } from './code-graph';

/** PhaseController là phần duy nhất của game được dùng timer (chỉ chạy trên GM, không tính state). */
const EXEMPT = new Set(['src/game/phase-controller.ts']);

const FORBIDDEN: [RegExp, string][] = [
  [/\bMath\.random\s*\(/, 'Math.random(): mọi ngẫu nhiên phải lấy từ seed trong GameStarted (ADR-08)'],
  [/\bDate\.now\s*\(|\bnew\s+Date\s*\(/, 'đọc giờ hệ thống: thời gian trong game tính bằng offset, không bằng đồng hồ'],
  [/\bperformance\.now\s*\(/, 'performance.now(): không tất định'],
  [/\bprocess\.env\b/, 'process.env: cấu hình khác nhau giữa node làm state khác nhau'],
  [/\bset(?:Timeout|Interval|Immediate)\s*\(/, 'timer: chỉ PhaseController được dùng (ADR-04)'],
  [/from\s+['"](?:node:)?(?:fs|fs\/promises|net|http|https|dgram|child_process)['"]/, 'I/O trong luật game: apply phải thuần'],
  // crypto được phép cho sha256 (tất định, KR-02 hash.ts); chỉ cấm phần sinh ngẫu nhiên.
  [/\brandom(?:Bytes|UUID|Int|Fill(?:Sync)?)\s*\(|\bgetRandomValues\s*\(/, 'crypto random*: ngẫu nhiên phải lấy từ seed'],
];

describe('AT-P Tính tất định của luật game', () => {
  it('AT-P-01 src/game/ không dùng nguồn không tất định hay I/O', () => {
    const bad: string[] = [];
    for (const f of listTs(path.join(SRC, 'game')).filter((x) => !EXEMPT.has(rel(x)))) {
      const code = codeWithoutComments(f);
      for (const [re, why] of FORBIDDEN) if (re.test(code)) bad.push(`${rel(f)}: ${why}`);
    }
    expect(bad).toEqual([]);
  });

  it('AT-P-02 không dùng console.* trong src/ (dùng logger pino có nodeId/term/lamport, NFR-OBS-01)', () => {
    const bad = listTs(SRC)
      .filter((f) => rel(f) !== 'src/main.ts')
      .filter((f) => /\bconsole\.(log|info|warn|error|debug)\s*\(/.test(codeWithoutComments(f)))
      .map(rel);
    expect(bad).toEqual([]);
  });
});
