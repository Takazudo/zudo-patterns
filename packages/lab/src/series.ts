import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** The pattern series this lab works on, relative to the repository root. The only place that names it. */
const SERIES_FOLDER = process.env.LAB_SERIES ?? 'packages/patterns';

export const SOURCE_CONDITION = 'zudo-patterns-source';

/** Folders of the series, relative to the repository root, with `/` on every system. */
export const SERIES = {
  src: `${SERIES_FOLDER}/src`,
  patterns: `${SERIES_FOLDER}/src/patterns`,
} as const;

/** The source file behind one export of the series package, or null when it has none (yet). */
export function seriesEntry(subpath: './loaders' | './families' | './search-metadata'): string | null {
  const manifest = path.join(REPO_ROOT, SERIES_FOLDER, 'package.json');
  if (!existsSync(manifest)) return null;
  const { exports = {} } = JSON.parse(readFileSync(manifest, 'utf8')) as {
    exports?: Record<string, Record<string, string> | undefined>;
  };
  const source = exports[subpath]?.[SOURCE_CONDITION];
  if (!source) return null;
  const file = path.join(REPO_ROOT, SERIES_FOLDER, source);
  return existsSync(file) ? file : null;
}
