/**
 * AT-L: quy tắc tầng (Clean Architecture) và Dependency Inversion.
 * Xem docs/03-architecture.md §3.3 và CONTRIBUTING.md. Lỗi in ra: file → import vi phạm → lý do.
 */
import * as path from 'node:path';
import { SRC, codeWithoutComments, importCycles, layerOf, listTs, localImports, rel } from './code-graph';

type Rule = (target: string) => boolean;
const inLayer = (...layers: string[]): Rule => (t) => layers.includes(layerOf(t));
const file = (relPath: string): Rule => (t) => rel(t) === relPath;

/**
 * Tầng → những gì được phép import. Mọi thứ khác là vi phạm.
 * Mọi hợp đồng (interface, kiểu dữ liệu) nằm ở src/shared/ và ai cũng được import; shared không import tầng nào.
 */
const ALLOWED: Record<string, Rule[]> = {
  shared: [inLayer('shared')],
  clock: [inLayer('clock', 'shared')],
  transport: [inLayer('transport', 'shared', 'clock')],
  cluster: [inLayer('cluster', 'transport', 'shared', 'clock'), file('src/replication/log-store.ts')],
  replication: [inLayer('replication', 'cluster', 'transport', 'shared', 'clock')],
  game: [inLayer('game', 'shared')],
  gateway: [inLayer('gateway', 'game', 'shared', 'clock')],
  admin: [inLayer('admin', 'shared')],
  stats: [inLayer('stats', 'shared')],
  bootstrap: [() => true],
  root: [() => true],
};

const WHY: Record<string, string> = {
  shared: 'shared chỉ chứa hợp đồng, không được biết tầng nào khác (nếu cần kiểu của tầng khác thì kiểu đó thuộc về shared)',
  game: 'game chỉ được biết src/shared, không biết mạng hay replication (docs/03 §3.3, checklist #17)',
  gateway: 'gateway chỉ dùng interface trong src/shared của lõi cụm, không dùng lớp cụ thể (DIP)',
  admin: 'admin chỉ dùng interface trong src/shared (FaultInjectorPort, NodeStatus) (DIP)',
  transport: 'transport là tầng thấp nhất, không được biết tầng trên',
  clock: 'clock là tiện ích độc lập',
};

const files = listTs(SRC);

describe('AT-L Quy tắc tầng', () => {
  it('AT-L-01 mỗi import trong src/ đúng chiều phụ thuộc giữa các tầng', () => {
    const violations: string[] = [];
    for (const f of files) {
      const layer = layerOf(f);
      const rules = ALLOWED[layer];
      if (!rules) {
        violations.push(`${rel(f)}: tầng "${layer}" chưa có trong bảng ALLOWED của test/architecture/layers.spec.ts`);
        continue;
      }
      for (const t of localImports(f).filter((x) => x.startsWith(SRC))) {
        if (!rules.some((r) => r(t))) {
          violations.push(`${rel(f)} → ${rel(t)}\n    lý do: ${WHY[layer] ?? `tầng ${layer} không được import tầng ${layerOf(t)}`}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('AT-L-02 không file nào ngoài main.ts import src/bootstrap/ (composition root nằm ở rìa)', () => {
    const bad = files
      .filter((f) => !['bootstrap', 'root'].includes(layerOf(f)))
      .flatMap((f) => localImports(f).filter((t) => layerOf(t) === 'bootstrap').map((t) => `${rel(f)} → ${rel(t)}`));
    expect(bad).toEqual([]);
  });

  it('AT-L-03 không có import vòng tròn lúc chạy', () => {
    const cycles = importCycles(files).map((c) => c.map(rel).join(' → '));
    expect(cycles).toEqual([]);
  });

  it('AT-L-04 lớp hạ tầng cụ thể chỉ được `new` trong src/bootstrap/ hoặc src/main.ts (DIP)', () => {
    const CONCRETE = [
      'TcpTransport', 'InMemoryTransport', 'RpcClient', 'RpcServer', 'ConsensusModule', 'ReplicationService',
      'RaftActionLog', 'LogStore', 'MetaStore', 'SnapshotStore', 'FaultInjector', 'ElectionTimer',
    ];
    const re = new RegExp(`\\bnew\\s+(${CONCRETE.join('|')})\\s*\\(`, 'g');
    const bad: string[] = [];
    for (const f of files.filter((x) => !['bootstrap', 'root'].includes(layerOf(x)))) {
      for (const m of codeWithoutComments(f).matchAll(re)) {
        bad.push(`${rel(f)}: new ${m[1]}(...) — nhận qua constructor dạng interface, để bootstrap tạo`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('AT-L-06 src/shared/ chỉ là hợp đồng: không import package ngoài hay node:*, không I/O (để dùng lại cho dự án khác)', () => {
    const bad = listTs(path.join(SRC, 'shared'))
      .filter((f) => /from\s+['"](?!\.)[^'"]+['"]/.test(codeWithoutComments(f)))
      .map((f) => `${rel(f)}: import package ngoài/node:* — shared chỉ chứa kiểu và interface`);
    expect(bad).toEqual([]);
  });

  it('AT-L-05 thư mục test/unit/ chia theo tầng để hai người không sửa chung file', () => {
    const allowed = new Set(['shared', 'transport', 'cluster', 'replication', 'clock', 'game', 'gateway', 'admin', 'stats']);
    const bad = listTs(path.join(SRC, '../test/unit'))
      .map((f) => rel(f))
      .filter((r) => !allowed.has(r.split('/')[2] ?? '') || r.split('/').length < 4);
    expect(bad).toEqual([]);
  });
});
