import { parseArgs } from 'node:util';
import { createLabServer } from '../server.ts';

const DEFAULT_PORT = 14370;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: String(DEFAULT_PORT) }, help: { type: 'boolean', short: 'h' } },
});
if (values.help) {
  console.log(`Usage: pnpm lab [<slug>...] [--port <number>]

Opens the Pattern Lab in a browser. It lists the patterns you name, or else the
ones changed since this branch left main. Any pattern can be opened by name.`);
  process.exit(0);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Not a port: "${values.port}"`);

const lab = createLabServer({ port, ...(positionals.length > 0 && { listSlugs: () => positionals }) });
console.log(`Pattern Lab: ${await lab.listen()}`);
