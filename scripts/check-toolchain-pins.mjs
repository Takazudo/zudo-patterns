#!/usr/bin/env node
/** mise.toml is the source of the Node.js and pnpm versions. Its copies must agree. */
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const mise = read('mise.toml');
const pin = (tool) => mise.match(new RegExp(`^${tool} = "([^"]+)"$`, 'm'))?.[1];

const pairs = [
  ['.node-version', read('.node-version').trim(), pin('node')],
  ['package.json packageManager', JSON.parse(read('package.json')).packageManager, `pnpm@${pin('pnpm')}`],
];
const wrong = pairs.filter(([, actual, expected]) => actual !== expected);
for (const [label, actual, expected] of wrong) console.error(`${label} is ${actual}, mise.toml says ${expected}`);
if (wrong.length > 0) process.exit(1);
console.log(`Node ${pin('node')}, pnpm ${pin('pnpm')}: all copies agree.`);
