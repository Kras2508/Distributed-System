/**
 * AT-T: kiểm chính bộ test. Code có logic thì phải có test; test phải thật sự khẳng định điều gì đó;
 * không được bỏ qua hay chạy riêng test; tên test mang ID trong docs/10-test-plan.md.
 * Việc test có kiểm ĐÚNG hành vi hay không (expected đúng spec, đủ case biên) do Claude review.
 */
import * as path from 'node:path';
import {
  SRC, TEST, focusedOrSkippedSuites, hasLogic, isPort, isStub, layerOf, listTs, localImports, rel, testCases,
} from './code-graph';

const specs = listTs(TEST).filter((f) => f.endsWith('.spec.ts'));
const nonArchSpecs = specs.filter((f) => !f.startsWith(path.join(TEST, 'architecture')));
const ID = /^(UT|CT|CH|AT)-[A-Z0-9]+(-[A-Z0-9]+)*\b/;

describe('AT-T Chất lượng bộ test', () => {
  it('AT-T-01 mỗi file src/ có logic (không phải stub TODO, không phải *.port.ts, không phải bootstrap) được ít nhất một test import', () => {
    const imported = new Set(specs.flatMap((s) => localImports(s)));
    const helpers = listTs(TEST).filter((f) => !f.endsWith('.spec.ts'));
    helpers.forEach((h) => localImports(h).forEach((t) => imported.add(t)));
    const missing = listTs(SRC)
      .filter((f) => !['bootstrap', 'root'].includes(layerOf(f)))
      .filter((f) => !isPort(f) && !isStub(f) && hasLogic(f))
      .filter((f) => !imported.has(f))
      .map((f) => `${rel(f)}: chưa có test nào import file này (viết test ở test/unit/${layerOf(f)}/)`);
    expect(missing).toEqual([]);
  });

  it('AT-T-02 mỗi test case có ít nhất một expect/assert', () => {
    const bad = nonArchSpecs.flatMap((f) => testCases(f).filter((t) => !t.hasExpect).map((t) => `${rel(f)}:${t.line} "${t.title}"`));
    expect(bad).toEqual([]);
  });

  it('AT-T-03 không có it.only / it.skip / xit / describe.only / describe.skip', () => {
    const bad = specs.flatMap((f) => [
      ...testCases(f).filter((t) => t.modifier === 'only' || t.modifier === 'skip').map((t) => `${rel(f)}:${t.line} "${t.title}" (${t.modifier})`),
      ...focusedOrSkippedSuites(f).map((m) => `${rel(f)}: ${m}`),
    ]);
    expect(bad).toEqual([]);
  });

  it('AT-T-04 tên mỗi test case bắt đầu bằng ID trong docs/10 (UT-…, CT-…, CH-…)', () => {
    const bad = specs.flatMap((f) => testCases(f).filter((t) => !ID.test(t.title)).map((t) => `${rel(f)}:${t.line} "${t.title}"`));
    expect(bad).toEqual([]);
  });

  it('AT-T-05 test unit nằm đúng thư mục tầng của code nó kiểm', () => {
    const bad = specs
      .filter((f) => f.startsWith(path.join(TEST, 'unit')))
      .flatMap((f) => {
        const dir = rel(f).split('/')[2];
        const layers = [...new Set(localImports(f).filter((t) => t.startsWith(SRC)).map(layerOf))];
        return layers.length > 0 && !layers.includes(dir) ? [`${rel(f)} kiểm ${layers.join(', ')} nhưng nằm trong test/unit/${dir}/`] : [];
      });
    expect(bad).toEqual([]);
  });
});
