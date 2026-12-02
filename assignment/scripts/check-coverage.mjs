// Cổng coverage theo từng file (chạy sau `jest --coverage`). Owner: chung.
// Lõi (transport, cluster, replication, game) ≥ 80% dòng; phần khác ≥ 70%.
// Bỏ qua file còn là stub (`throw new Error('TODO ...')`): chưa cài thì chưa đòi coverage.
import { readFileSync, existsSync } from 'node:fs';
import { relative } from 'node:path';

const SUMMARY = 'coverage/coverage-summary.json';
if (!existsSync(SUMMARY)) {
  console.error(`Không thấy ${SUMMARY}. Chạy: npm run test:ci`);
  process.exit(1);
}
const CORE = /^src\/(transport|cluster|replication|game)\//;
const summary = JSON.parse(readFileSync(SUMMARY, 'utf8'));
const fails = [];
for (const [file, s] of Object.entries(summary)) {
  if (file === 'total') continue;
  const rel = relative(process.cwd(), file).split('\\').join('/');
  if (/throw new Error\(['"`]TODO/.test(readFileSync(file, 'utf8'))) continue;
  const min = CORE.test(rel) ? 80 : 70;
  const pct = s.lines.total === 0 ? 100 : s.lines.pct;
  const mark = pct >= min ? 'ok ' : 'LOW';
  console.log(`${mark} ${String(pct).padStart(6)}% (cần ${min}%)  ${rel}`);
  if (pct < min) fails.push(`${rel}: ${pct}% < ${min}% dòng được test chạy qua`);
}
if (fails.length) {
  console.error('\nCoverage chưa đạt:\n  ' + fails.join('\n  '));
  process.exit(1);
}
console.log('\nCoverage đạt.');
