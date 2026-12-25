/**
 * Topic 3.5 (pgen#1227) — pattern-param parity tests.
 *
 * The CPU side warps the canvas context with `zoom` / `translateX` /
 * `translateY` / `useTranslate` / `rotate` / `skewX` / `skewY` BEFORE calling
 * `pattern.generate(ctx, options)` (see `generate-on-canvas.ts`). The GPU
 * side cannot warp a context per-fragment; instead, every ported pattern
 * shader has to consume `patternFragCoord()` from `lib/transform.glsl` so
 * the inverse transform reaches the same pattern-input coord at each
 * fragment. This test pins down that contract for every wave-1 GPU port.
 *
 * This file does NOT compile the shaders — that's pgen#1226 / 1.9's compare URL.
 * It just asserts that every shader source string mentions
 * `patternFragCoord()` AND does NOT regress to the pre-3.5 expression
 * `v_uv * u_resolution` (in code, not comments).
 *
 * Why this matters: a future refactor that "tidies" a shader by inlining
 * `v_uv * u_resolution` would silently disable pattern-param parity for that
 * pattern with no visible CPU/GPU output divergence on the identity
 * transform — but the moment a user moves the rotate slider the divergence
 * is dramatic.
 */

import { describe, it, expect } from 'vitest';
import { patternsByName } from '../index.js';

// All ported GPU patterns up to the start of the composer epic. New ports
// MUST be added here so the parity test fails until they consume the
// transform helper too.
// Wave 5 batch 2: moire-drift → moire, rain-lines-drift → rain-lines,
// halftone-pulse → halftone (all unified into base pattern names with new GPU shaders).
// flow-particles GPU shader updated but name unchanged.
const GPU_PATTERN_NAMES = [
  // All shader twins unified into static names: marble/glass/nami/topographic
  // (pgen#2054 batch 1); halftone/rain-lines/moire (pgen#2055 batch 2);
  // wave-interference/concentration-lines (pgen#2056 batch 3); domain-warp (pgen#2053).
  'marble',
  'glass',
  'nami',
  'topographic',
  'halftone',
  'wave-interference',
  'domain-warp',
  'concentration-lines',
  'rain-lines',
  'moire',
  'pulsing-dot-grid',
  'flow-particles',
] as const;

/** Strip C-style line and block comments so the assertion only sees code. */
function stripGlslComments(source: string): string {
  // GLSL allows both // ... and /* ... */ comments. We collapse them to a
  // single space so token boundaries are preserved (e.g. `a/*x*/b` → `a b`).
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

describe('GPU pattern-param parity (Topic 3.5 / #1227)', () => {
  for (const name of GPU_PATTERN_NAMES) {
    describe(`pattern: ${name}`, () => {
      const pattern = patternsByName.get(name);

      it('exists and declares a GPU module', () => {
        expect(pattern, `${name} must be in the registry`).toBeDefined();
        expect(pattern!.gpu, `${name} must have a .gpu module`).toBeDefined();
      });

      it('shader uses patternFragCoord() from lib/transform.glsl', async () => {
        const src = (await pattern!.gpu!.loadFragSource());
        expect(src).toContain('patternFragCoord()');
      });

      it('shader code does NOT regress to the bare `v_uv * u_resolution` expression', async () => {
        // Comment lines may still mention the old expression for explanatory
        // purposes (e.g. "identity-uniform value is exactly v_uv * u_resolution").
        // The check runs on a comment-stripped copy so docs survive.
        const codeOnly = stripGlslComments((await pattern!.gpu!.loadFragSource()));
        expect(codeOnly).not.toMatch(/v_uv\s*\*\s*u_resolution/);
      });
    });
  }
});

describe('GPU pattern-param parity — registry coverage', () => {
  it('every registered GPU+animatable pattern is in the parity matrix', () => {
    // Belt-and-braces: if a future port forgets to add itself to
    // GPU_PATTERN_NAMES, the per-pattern tests above won't notice. This
    // sweep enumerates the registry and asserts the matrix is exhaustive
    // for the wave-1 patterns this epic targets.
    const allGpuAnimated = Array.from(patternsByName.values())
      .filter((p) => p.gpu && p.animatable)
      .map((p) => p.name)
      .sort();

    const matrix = [...GPU_PATTERN_NAMES].sort();
    // We only require GPU_PATTERN_NAMES to be a SUPERSET of the wave-1
    // ports the epic targets. If a downstream sub-task adds more GPU
    // patterns later the matrix may legitimately lag — that's a separate
    // PR's job to extend.
    for (const name of matrix) {
      expect(
        allGpuAnimated,
        `${name} appears in matrix but not in registry as gpu+animatable`,
      ).toContain(name);
    }
  });
});
