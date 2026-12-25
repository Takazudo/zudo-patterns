#!/usr/bin/env node
/**
 * Compiles the shader of every animated pattern in the built package.
 * Build first: `pnpm build`.
 *
 *   node scripts/check-shaders.mjs [<folder of the pattern package>]
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileShaders } from './lib/compile-shaders.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (file) => import(pathToFileURL(path.join(root, file)).href);

const { assembleShader, libModules, PATTERN_SHADER_INCLUDES } = await load('packages/sdk/dist/glsl.js');
const assemble = (userSource) => assembleShader({ userSource, includes: PATTERN_SHADER_INCLUDES, libModules });

// A fault that must be found, so that a check which finds nothing is not taken for a pass.
const CONTROLS = [
  { name: 'control: correct', source: assemble('void main() { outColor = vec4(v_uv, 0.0, 1.0); }') },
  { name: 'control: faulty', source: assemble('void main() { outColor = vec4(vec3(0.0, 0.0, 0.0), 1.0); }') },
];
const found = compileShaders(CONTROLS);
if (found.length !== 1 || found[0].name !== 'control: faulty') {
  throw new Error(`The check itself does not work: ${JSON.stringify(found)}`);
}

const folder = process.argv[2] ?? 'packages/patterns';
if (!existsSync(path.join(root, folder, 'package.json'))) {
  console.log(`${folder} does not exist yet. Only the check itself was tested.`);
  process.exit(0);
}
const { patternRegistry } = await load(path.join(folder, 'dist/index.js'));
const shaders = [];
for (const pattern of patternRegistry) {
  if (pattern.gpu) shaders.push({ name: pattern.name, source: assemble(await pattern.gpu.loadFragSource()) });
}
if (shaders.length === 0) throw new Error(`${folder} has no pattern with a shader`);

// Every shader file belongs to the registered pattern of the same name.
const listed = new Set(shaders.map(({ name }) => name));
const missing = readdirSync(path.join(root, folder, 'src'), { recursive: true })
  .filter((file) => file.endsWith('.frag') && !listed.has(path.basename(file, '.frag')));
if (missing.length > 0) throw new Error(`No registered pattern uses these shaders: ${missing.join(', ')}`);

const failures = compileShaders(shaders);
for (const { name, log } of failures) console.error(`\n${name}\n${log.trim()}`);
console.log(`\n${shaders.length - failures.length} of ${shaders.length} shaders compile and link.`);
if (failures.length > 0) process.exit(1);
