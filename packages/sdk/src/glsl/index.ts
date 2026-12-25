/**
 * Public API of the GLSL utility library (sub-task 1.4).
 *
 * Downstream consumers (sub-tasks 1.5, 1.8) import from the package's
 * `./glsl` subpath:
 *
 *     import { assembleShader, libModules } from '@takazudo/zudo-patterns-sdk/glsl';
 *
 * The subpath export is declared in this package's package.json. Sub-task
 * 1.2's main `src/index.ts` (the `.` export) is owned separately and may
 * choose to re-export from here for convenience; keeping `./glsl` as a
 * dedicated entry point isolates the GLSL lib from runtime churn during
 * parallel development.
 */

export {
  assembleShader,
  PATTERN_SHADER_INCLUDES,
  type AssembleOptions,
  type LibraryName,
} from './assemble.js';
export { libModules } from './lib/index.js';
