/**
 * Checks the types of packages/patterns in parts.
 *
 * One TypeScript program with every pattern needs more memory with every new
 * pattern. Here each part has the full source of its own files, and of the pattern
 * modules in other parts only the declarations. Every file is checked with its
 * full source, with the options of the tsconfig.
 */
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const PART_SIZE = 500;
const pkg = join(dirname(fileURLToPath(import.meta.url)), '../packages/patterns');
const patternsDir = join(pkg, 'src/patterns');
const formatHost = { getCanonicalFileName: (f) => f, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' };

const config = ts.getParsedCommandLineOfConfigFile(join(pkg, 'tsconfig.json'), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => {
    throw new Error(ts.formatDiagnostic(d, formatHost));
  },
});
if (config.errors.length) throw new Error(ts.formatDiagnostics(config.errors, formatHost));

const isPatternModule = (file) => dirname(file) === patternsDir && !file.endsWith('.d.ts') && file !== join(patternsDir, 'index.ts');
const modules = config.fileNames.filter(isPatternModule);
const ambient = config.fileNames.filter((f) => f.endsWith('.d.ts'));
const parts = [config.fileNames.filter((f) => !isPatternModule(f))];
for (let i = 0; i < modules.length; i += PART_SIZE) parts.push([...ambient, ...modules.slice(i, i + PART_SIZE)]);

const declarations = new Map();
/** The declarations of a module, or its source when TypeScript cannot declare it alone. */
function declarationOf(file, source) {
  if (!declarations.has(file)) {
    const { outputText, diagnostics } = ts.transpileDeclaration(source, {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { target: config.options.target, module: config.options.module, isolatedDeclarations: true },
    });
    declarations.set(file, diagnostics?.length ? undefined : outputText);
  }
  return declarations.get(file) ?? source;
}

function check(files) {
  const own = new Set(files);
  const host = ts.createCompilerHost(config.options);
  const readFile = host.readFile.bind(host);
  host.getSourceFile = (file, languageVersion) => {
    const source = readFile(file);
    if (source === undefined) return undefined;
    const text = isPatternModule(file) && !own.has(file) ? declarationOf(file, source) : source;
    return ts.createSourceFile(file, text, languageVersion);
  };
  return ts.getPreEmitDiagnostics(ts.createProgram({ rootNames: files, options: config.options, host }));
}

const errors = new Set();
for (const files of parts) {
  for (const diagnostic of check(files)) errors.add(ts.formatDiagnostic(diagnostic, formatHost));
}
if (errors.size) {
  process.stderr.write([...errors].join(''));
  console.error(`${errors.size} type errors in ${relative(process.cwd(), pkg) || '.'}`);
  process.exit(1);
}
console.log(`Types of ${config.fileNames.length} files checked in ${parts.length} parts.`);
