/**
 * Đọc mã nguồn bằng TypeScript compiler API để các test kiến trúc kiểm được import, lớp, interface, test case.
 * Owner: chung. Không phụ thuộc code trong src/, chỉ đọc file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

export const ROOT = path.resolve(__dirname, '../..');
export const SRC = path.join(ROOT, 'src');
export const TEST = path.join(ROOT, 'test');

export function rel(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

export function listTs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => path.join(dir, f))
    .sort();
}

const cache = new Map<string, ts.SourceFile>();
export function parse(file: string): ts.SourceFile {
  let sf = cache.get(file);
  if (!sf) {
    sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    cache.set(file, sf);
  }
  return sf;
}

/** Import/export-from tương đối, đã resolve ra file .ts tuyệt đối. Bỏ qua import package. */
export function localImports(file: string, opts: { runtimeOnly?: boolean } = {}): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = ts.isImportDeclaration(node) ? !!node.importClause?.isTypeOnly : node.isTypeOnly;
      if (opts.runtimeOnly && typeOnly) return;
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(file), spec);
        const hit = [base + '.ts', path.join(base, 'index.ts'), base].find((p) => fs.existsSync(p) && p.endsWith('.ts'));
        if (hit) out.push(hit);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return out;
}

/** Tầng của một file trong src/: transport, cluster, replication, game, gateway, admin, clock, stats, shared, bootstrap, root. */
export function layerOf(file: string): string {
  const r = path.relative(SRC, file).split(path.sep);
  return r.length > 1 ? r[0] : 'root';
}

/** File hợp đồng: mọi thứ trong src/shared/ (chỉ kiểu và interface, không có logic nghiệp vụ). */
export function isPort(file: string): boolean {
  return layerOf(file) === 'shared';
}

/** File chỉ là stub chưa cài đặt (còn `throw new Error('TODO ...')`). */
export function isStub(file: string): boolean {
  return /throw new Error\(['"`]TODO/.test(fs.readFileSync(file, 'utf8'));
}

/** File có logic thật: có function/method/arrow có thân, không chỉ khai báo kiểu. */
export function hasLogic(file: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
        ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isGetAccessor(node)) &&
      (node as ts.FunctionLikeDeclaration).body
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return found;
}

export function lineCount(file: string): number {
  return fs.readFileSync(file, 'utf8').split('\n').length;
}

/** Text không gồm comment, để kiểm từ khoá cấm mà không bắt nhầm trong comment. */
export function codeWithoutComments(file: string): string {
  const text = fs.readFileSync(file, 'utf8');
  const scanner = ts.createScanner(ts.ScriptTarget.ES2022, false, ts.LanguageVariant.Standard, text);
  let out = '';
  for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) {
    if (k === ts.SyntaxKind.SingleLineCommentTrivia || k === ts.SyntaxKind.MultiLineCommentTrivia) continue;
    out += scanner.getTokenText();
  }
  return out;
}

export interface TestCase {
  file: string;
  title: string;
  line: number;
  hasExpect: boolean;
  modifier: string | null; // only | skip | todo | null
}

/** Mọi lời gọi it()/test() (kể cả it.only, it.skip, xit) trong một file test. */
export function testCases(file: string): TestCase[] {
  const sf = parse(file);
  const out: TestCase[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let name = '';
      let modifier: string | null = null;
      if (ts.isIdentifier(callee)) name = callee.text;
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        name = callee.expression.text;
        modifier = callee.name.text;
      }
      if (['it', 'test', 'xit', 'xtest', 'fit'].includes(name) && node.arguments.length > 0) {
        if (name.startsWith('x')) modifier = 'skip';
        if (name === 'fit') modifier = 'only';
        const first = node.arguments[0];
        const title = ts.isStringLiteralLike(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text + '…' : first.getText(sf);
        const body = node.arguments[1];
        out.push({
          file,
          title,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          hasExpect: body ? /\bexpect\s*\(|\bassert\w*\s*\(|\.rejects\b|\.resolves\b/.test(body.getText(sf)) : false,
          modifier,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** describe.only / describe.skip / xdescribe trong file test. */
export function focusedOrSkippedSuites(file: string): string[] {
  return codeWithoutComments(file).match(/\b(?:describe\.(?:only|skip)|xdescribe|fdescribe)\s*\(/g) ?? [];
}

export function interfaces(file: string): { name: string; methods: number; line: number }[] {
  const sf = parse(file);
  const out: { name: string; methods: number; line: number }[] = [];
  sf.statements.forEach((s) => {
    if (ts.isInterfaceDeclaration(s)) {
      const methods = s.members.filter(
        (m) => ts.isMethodSignature(m) || (ts.isPropertySignature(m) && m.type !== undefined && ts.isFunctionTypeNode(m.type)),
      ).length;
      out.push({ name: s.name.text, methods, line: sf.getLineAndCharacterOfPosition(s.getStart(sf)).line + 1 });
    }
  });
  return out;
}

export function classes(file: string): { name: string; publicMethods: number; line: number }[] {
  const sf = parse(file);
  const out: { name: string; publicMethods: number; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const publicMethods = node.members.filter((m) => {
        if (!ts.isMethodDeclaration(m)) return false;
        const mods = ts.getModifiers(m) ?? [];
        const hidden = mods.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword);
        return !hidden && !(m.name && ts.isPrivateIdentifier(m.name));
      }).length;
      out.push({ name: node.name.text, publicMethods, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Tìm chu trình import lúc chạy (bỏ qua `import type`, vì kiểu bị xoá khi biên dịch). */
export function importCycles(files: string[]): string[][] {
  const graph = new Map(files.map((f) => [f, localImports(f, { runtimeOnly: true }).filter((t) => t.startsWith(SRC))]));
  const cycles: string[][] = [];
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const dfs = (f: string) => {
    state.set(f, 1);
    stack.push(f);
    for (const t of graph.get(f) ?? []) {
      if (state.get(t) === 1) cycles.push(stack.slice(stack.indexOf(t)).concat(t));
      else if (!state.get(t)) dfs(t);
    }
    stack.pop();
    state.set(f, 2);
  };
  files.forEach((f) => !state.get(f) && dfs(f));
  return cycles;
}
