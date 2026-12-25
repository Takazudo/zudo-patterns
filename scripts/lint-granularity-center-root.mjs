#!/usr/bin/env node
/**
 * Patterns that zoom from their centre must keep the helper that does it
 * (pgen#2763). scripts/granularity-center-root.json lists them:
 *
 *   FIX-GRID       <name>.ts uses `centeredGridOrigin`
 *   FIX-CPU-NOISE  <name>.ts uses `centeredCoord`
 *   FIX-GPU-TWIN   <name>.ts uses `centeredCoord`, and <name>.frag has a uniform
 *                  with the prefix `u_base`
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PATTERNS_DIR = new URL('../packages/patterns/src/patterns/', import.meta.url);
const MANIFEST = new URL('./granularity-center-root.json', import.meta.url);

const readPattern = (dir, file) => {
  const url = new URL(file, dir);
  return existsSync(url) ? readFileSync(url, 'utf8') : null;
};

export function checkCenterRoots(manifest, dir) {
  const failures = [];
  const checkHelper = (name, helper) => {
    const source = readPattern(dir, `${name}.ts`);
    if (source === null) failures.push(`${name}: the source file is missing`);
    else if (!source.includes(helper)) failures.push(`${name}: it does not use ${helper}()`);
  };
  for (const name of manifest['FIX-GRID']) checkHelper(name, 'centeredGridOrigin');
  for (const name of manifest['FIX-CPU-NOISE']) checkHelper(name, 'centeredCoord');
  for (const name of manifest['FIX-GPU-TWIN']) {
    checkHelper(name, 'centeredCoord');
    const shader = readPattern(dir, `${name}.frag`);
    if (shader === null) failures.push(`${name}: the shader is missing`);
    else if (!/\bu_base\w*/.test(shader)) failures.push(`${name}: the shader has no u_base uniform`);
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const failures = checkCenterRoots(manifest, PATTERNS_DIR);
  if (failures.length > 0) {
    console.error(`${failures.length} center-root problem(s):\n${failures.map((line) => `  ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`${Object.values(manifest).flat().length} patterns keep their center-root helper.`);
}
