/**
 * AT-S: các dấu hiệu đo được tự động của SOLID. Phần không đo được (OCP, LSP, đặt trách nhiệm đúng chỗ)
 * do Claude review theo REVIEW.md mục SOLID.
 *  - S (Single Responsibility): file và lớp không phình to.
 *  - I (Interface Segregation): interface nhỏ, mỗi bên chỉ phụ thuộc phần nó cần.
 *  - D (Dependency Inversion): xem AT-L-01 (chỉ import *.port.ts) và AT-L-04 (không `new` lớp hạ tầng).
 */
import { SRC, classes, interfaces, lineCount, listTs, rel } from './code-graph';

const MAX_FILE_LINES = 300;
const MAX_PUBLIC_METHODS = 10;
const MAX_INTERFACE_METHODS = 8;

const files = listTs(SRC);

describe('AT-S Dấu hiệu SOLID', () => {
  it(`AT-S-01 [S] mỗi file trong src/ ≤ ${MAX_FILE_LINES} dòng (to hơn → tách trách nhiệm)`, () => {
    const bad = files.filter((f) => lineCount(f) > MAX_FILE_LINES).map((f) => `${rel(f)}: ${lineCount(f)} dòng`);
    expect(bad).toEqual([]);
  });

  it(`AT-S-02 [S] mỗi lớp ≤ ${MAX_PUBLIC_METHODS} phương thức public`, () => {
    const bad = files.flatMap((f) =>
      classes(f).filter((c) => c.publicMethods > MAX_PUBLIC_METHODS).map((c) => `${rel(f)}:${c.line} class ${c.name}: ${c.publicMethods} public method`),
    );
    expect(bad).toEqual([]);
  });

  it(`AT-S-03 [I] mỗi interface ≤ ${MAX_INTERFACE_METHODS} phương thức`, () => {
    const bad = files.flatMap((f) =>
      interfaces(f).filter((i) => i.methods > MAX_INTERFACE_METHODS).map((i) => `${rel(f)}:${i.line} interface ${i.name}: ${i.methods} method`),
    );
    expect(bad).toEqual([]);
  });

  it('AT-S-04 [D] mỗi file *.port.ts chỉ chứa kiểu/interface (và lớp lỗi), không chứa logic nghiệp vụ', () => {
    const bad = files
      .filter((f) => f.endsWith('.port.ts'))
      .flatMap((f) => classes(f).filter((c) => !/Error$/.test(c.name)).map((c) => `${rel(f)}:${c.line} class ${c.name}`));
    expect(bad).toEqual([]);
  });
});
