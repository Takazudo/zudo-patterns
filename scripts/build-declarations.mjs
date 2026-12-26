/**
 * Writes the declaration files of packages/patterns/dist, one source file at a time.
 *
 * A normal declaration build reads every pattern into one TypeScript program,
 * which needs more memory with every new pattern. The public files name all their
 * types, so TypeScript can declare each one alone. When one does not, this fails.
 * `pnpm typecheck` checks the types themselves.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '../packages/patterns');
const { exports } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));

const declared = Object.values(exports)
  .map((entry) => entry?.types)
  .filter(Boolean)
  .map((types) => types.replace(/^\.\/dist\//, '').replace(/\.d\.ts$/, ''));

const queue = [...new Set(declared)];
const done = new Set();
for (const name of queue) {
  if (done.has(name)) continue;
  done.add(name);
  const fileName = join(pkg, 'src', `${name}.ts`);
  const { outputText, diagnostics } = ts.transpileDeclaration(readFileSync(fileName, 'utf8'), {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, isolatedDeclarations: true },
  });
  if (diagnostics?.length) {
    throw new Error(ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => pkg, getNewLine: () => '\n' }));
  }
  const out = join(pkg, 'dist', `${name}.d.ts`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, outputText);
  // A declaration that points to another source file needs that one too.
  for (const { fileName: target } of ts.preProcessFile(outputText).importedFiles) {
    if (target.startsWith('.')) queue.push(join(dirname(name), target).replace(/\.js$/, ''));
  }
}
console.log(`${done.size} declaration files written: ${[...done].join(', ')}`);
