/**
 * GLSL library bundle — exports each .glsl file as a string constant.
 *
 * BUILD-TOOLING ASSUMPTION (read carefully — sub-task 1.5 will verify both):
 *
 *   - Vite (viewer dev/build): handles `?raw` natively. No extra config.
 *   - tsup (root bundle): sub-task 1.5 will set
 *       `loader: { '.glsl': 'text' }`
 *     in `tsup.config.ts` so esbuild inlines the file contents as strings.
 *     Until that lands, downstream consumers running through tsup will
 *     fail to import this module.
 *
 *   - Vitest: NEITHER of the above applies by default. To keep the
 *     `assembleShader` unit test free of any tooling dependency, the
 *     test imports `assemble.ts` directly and passes string literals,
 *     never touching `lib/index.ts`. See `assemble.ts` doc-comment for
 *     the contract: `assembleShader` accepts pre-loaded library strings,
 *     so it's the caller's job (browser code path) to load them via
 *     `?raw` imports of `lib/index.ts`. This keeps the assembly logic
 *     trivially testable.
 *
 * If a downstream package needs to add or rename a lib chunk, update
 * BOTH the import list below AND the `LibraryName` type in `assemble.ts`.
 */

import precision from './precision.glsl?raw';
import uniforms from './uniforms.glsl?raw';
import transform from './transform.glsl?raw';
import hash from './hash.glsl?raw';
import noise2d from './noise2d.glsl?raw';
import fbm from './fbm.glsl?raw';
import helpers2 from './helpers2.glsl?raw';
import palette from './palette.glsl?raw';

import type { LibraryName } from '../assemble.js';

export const libModules: Record<LibraryName, string> = {
  precision,
  uniforms,
  transform,
  hash,
  noise2d,
  fbm,
  helpers2,
  palette,
};
