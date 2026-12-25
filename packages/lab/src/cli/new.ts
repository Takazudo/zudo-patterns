import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nameProblem, patternSource, toCamelCase } from '../scaffold.ts';
import { REPO_ROOT, SERIES } from '../series.ts';

const [slug, ...extra] = process.argv.slice(2);
if (!slug || extra.length > 0 || slug.startsWith('-')) {
  console.error('Usage: pnpm new <slug>\n\nCreates the source file of a new pattern.');
  process.exit(slug === '--help' || slug === '-h' ? 0 : 1);
}
const problem = nameProblem(slug);
if (problem) {
  console.error(problem);
  process.exit(1);
}

const file = path.join(SERIES.patterns, `${slug}.ts`);
try {
  await writeFile(path.join(REPO_ROOT, file), patternSource(slug), { flag: 'wx' });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  console.error(`${file} exists already.`);
  process.exit(1);
}
console.log(`Created ${file}

See it with \`pnpm lab\`, \`pnpm sheet ${slug}\` and \`pnpm check ${slug}\`. It does not have to be registered for that.
To register it, add { name: '${toCamelCase(slug)}', file: './${slug}.js' } to the pattern index data and run \`pnpm gen\`.`);
