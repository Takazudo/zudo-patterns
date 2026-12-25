/**
 * Shader source assembler.
 *
 * Stitches lib/*.glsl chunks ahead of the user's fragment-shader source so
 * patterns can `#include` nothing and just write the body. Output is a
 * single GLSL ES 3.0 source string ready for `gl.shaderSource()`.
 *
 * DESIGN: assembleShader takes the lib strings as input rather than
 * importing `lib/index.ts` itself. This keeps the assembly logic free of
 * any build-tool dependency (no `?raw`, no `fs.readFileSync`), so the
 * unit test can pass plain string literals. Browser callers do:
 *
 *     import { libModules } from './glsl/lib/index.js';
 *     import { assembleShader } from './glsl/assemble.js';
 *     const src = assembleShader({
 *       userSource: myPattern.frag,
 *       libModules,
 *     });
 *
 * If `libModules` is omitted, the assembler will throw if any `includes`
 * entry is requested — there is intentionally no fallback that would mask
 * a build-config error. (We want a loud failure, not silently-empty libs.)
 */

/** Names of the lib chunks shipped under `./lib/`. */
export type LibraryName =
  | 'precision'
  | 'uniforms'
  | 'transform'
  | 'hash'
  | 'noise2d'
  | 'fbm'
  | 'helpers2'
  | 'palette';

/**
 * Canonical include list every shipped pattern shader is assembled with.
 *
 * SINGLE SOURCE OF TRUTH. All three viewer-side GPU dispatch sites
 * (`useGpuCanvas`, `gpu-layer-render.renderViaGpu`, `useComposerGpuBg`)
 * import this constant instead of hardcoding the array, so adding a new lib
 * chunk here reaches every pattern shader at once and the lists can never
 * drift apart. The assembly regression test asserts on this exact ordering.
 *
 * Ordering contract:
 *   - `precision` / `uniforms` first (everything depends on them).
 *   - `transform` after `uniforms` (it references v_uv / u_resolution).
 *   - `hash` -> `noise2d` -> `fbm` -> `helpers2`: each later chunk reuses the
 *     helpers defined by the earlier ones (helpers2 reuses hash22/hash21).
 *   - `palette` last.
 */
export const PATTERN_SHADER_INCLUDES: ReadonlyArray<LibraryName> = [
  'precision',
  'uniforms',
  'transform',
  'hash',
  'noise2d',
  'fbm',
  'helpers2',
  'palette',
];

export interface AssembleOptions {
  /** User's fragment shader source. May or may not include `#version`. */
  userSource: string;
  /**
   * Which lib modules to include, in the order they will be concatenated.
   * Default: ['precision', 'uniforms'] — minimal but always-needed.
   * Pass an empty array `[]` for a no-lib shader (e.g. a colour-only debug
   * shader that supplies its own precision and uniforms).
   */
  includes?: ReadonlyArray<LibraryName>;
  /**
   * Map from lib name to its source string. Browser callers import this
   * from `./lib/index.js` (which uses `?raw`); tests pass literal strings.
   * Required if `includes` is non-empty.
   */
  libModules?: Readonly<Partial<Record<LibraryName, string>>>;
}

const DEFAULT_INCLUDES: ReadonlyArray<LibraryName> = ['precision', 'uniforms'];

/**
 * GLSL ES 3.0 version directive. Required by WebGL2. Always emitted by
 * the assembler so user shaders never need to write it themselves.
 */
const VERSION_DIRECTIVE = '#version 300 es\n';

/** Single-pass `#version` line stripper — works on both LF and CRLF inputs. */
const VERSION_LINE = /^[ \t]*#version[^\n]*\n?/m;

/**
 * Assemble a final fragment shader source string.
 *
 * Behavior:
 *   1. Always emits `#version 300 es\n` first (no matter what was in user source).
 *   2. If `userSource` contains a `#version` directive, it is stripped.
 *      We do this silently for now; sub-task 1.5 may add a dev-only console
 *      warning behind `import.meta.env?.DEV`. (TODO once 1.5 lands.)
 *   3. Lib chunks are concatenated in the order given by `includes`.
 *      Duplicate names are de-duplicated (first occurrence wins) so callers
 *      can include `'precision'` defensively without paying for it twice.
 *   4. User source is appended last.
 *
 * Throws if `includes` references a name that is missing from `libModules`,
 * which catches build-config mistakes loudly.
 */
export function assembleShader(options: AssembleOptions): string {
  const { userSource, includes = DEFAULT_INCLUDES, libModules } = options;

  // De-dupe while preserving order — first occurrence wins.
  const seen = new Set<LibraryName>();
  const orderedIncludes: LibraryName[] = [];
  for (const name of includes) {
    if (seen.has(name)) continue;
    seen.add(name);
    orderedIncludes.push(name);
  }

  // Validate every requested chunk has a source string. Silent no-op on
  // missing modules would hide a real bug (e.g. tsup `.glsl` loader not
  // configured, or sub-task 1.5 not yet landed); throw instead.
  if (orderedIncludes.length > 0) {
    if (!libModules) {
      throw new Error(
        `assembleShader: 'includes' requested ${orderedIncludes.length} ` +
          `lib chunk(s) but no 'libModules' were provided`,
      );
    }
    for (const name of orderedIncludes) {
      const src = libModules[name];
      if (typeof src !== 'string') {
        throw new Error(
          `assembleShader: lib module '${name}' is missing from libModules`,
        );
      }
    }
  }

  const parts: string[] = [VERSION_DIRECTIVE];

  for (const name of orderedIncludes) {
    // Tagged-comment header so the source is debuggable when WebGL barks
    // about a line number — devtools shows the lib name in the panel.
    parts.push(`// ── lib: ${name} ──\n`);
    parts.push(ensureTrailingNewline(libModules![name]!));
  }

  parts.push('// ── user source ──\n');
  parts.push(stripVersionDirective(userSource));

  return parts.join('');
}

/** Remove a single leading `#version ...` line if present. */
function stripVersionDirective(source: string): string {
  return source.replace(VERSION_LINE, '');
}

/** Make sure a chunk ends with `\n` so the next chunk doesn't merge into it. */
function ensureTrailingNewline(source: string): string {
  return source.endsWith('\n') ? source : source + '\n';
}
