/**
 * helpers2.glsl lib-chunk tests (pgen#2523, W1a).
 *
 * No WebGL2 context is available in vitest+jsdom, so — like the rest of the
 * GLSL suite — these are string-presence + assembly-order checks on the real
 * lib source, not compile/link checks. They guard that:
 *   1. Every helper the spec promises is defined in the chunk.
 *   2. The chunk reuses (does NOT redefine) the hash/noise helpers it depends
 *      on, so it can't collide with hash/noise2d/fbm at concat time.
 *   3. `assembleShader` places helpers2 after fbm and before palette, with its
 *      lib-tag header present, when given the canonical include list.
 */

import { describe, expect, it } from 'vitest';
import {
  assembleShader,
  libModules,
  PATTERN_SHADER_INCLUDES,
} from '../index.js';

const helpers2 = libModules.helpers2;

describe('helpers2.glsl — helper presence', () => {
  it('is registered in libModules as a non-empty string', () => {
    expect(typeof helpers2).toBe('string');
    expect(helpers2.length).toBeGreaterThan(0);
  });

  it.each([
    ['rot2', 'mat2 rot2(float a)'],
    ['voronoiF1F2', 'vec3 voronoiF1F2(vec2 p)'],
    ['curlNoise', 'vec2 curlNoise(vec2 p)'],
    ['hsv2rgb', 'vec3 hsv2rgb(vec3 c)'],
    ['rgb2hsv', 'vec3 rgb2hsv(vec3 c)'],
    ['toPolar', 'vec2 toPolar(vec2 p)'],
    ['fromPolar', 'vec2 fromPolar(vec2 rt)'],
    ['valueNoise', 'float valueNoise(vec2 p)'],
    ['smin', 'float smin(float a, float b, float k)'],
  ])('defines %s', (_name, signature) => {
    expect(helpers2).toContain(signature);
  });
});

describe('helpers2.glsl — no collisions with hash/noise2d/fbm', () => {
  it.each(['hash11', 'hash21', 'hash22', 'hash33', 'simplexNoise2D'])(
    'does not redefine %s (reuses the earlier lib chunk instead)',
    (fn) => {
      // A redefinition would be a `... <fn>(` followed by a body `{`. We only
      // expect *call sites* (e.g. `hash22(cell)`), never a `type <fn>(... ) {`
      // definition line. Guard against the obvious definition forms.
      expect(helpers2).not.toMatch(
        new RegExp(`(float|vec2|vec3|uint)\\s+${fn}\\s*\\(`),
      );
    },
  );

  it('does redefine none of the FBM entry points', () => {
    expect(helpers2).not.toMatch(/float\s+fbm\s*\(/);
  });

  it('actually CALLS the hash helpers it depends on (reuse contract, not just "absent definition")', () => {
    // voronoiF1F2 + valueNoise are documented to reuse hash22 / hash21 from
    // hash.glsl. Guard the call sites so a future refactor that silently drops
    // the dependency (and would then fail to link against the real lib set)
    // trips here rather than at GPU compile time.
    expect(helpers2).toMatch(/hash22\s*\(/);
    expect(helpers2).toMatch(/hash21\s*\(/);
  });
});

describe('helpers2 assembly order', () => {
  it('assembles after fbm and before palette via PATTERN_SHADER_INCLUDES', () => {
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: PATTERN_SHADER_INCLUDES,
      libModules,
    });
    const fbmIdx = out.indexOf('// ── lib: fbm ──');
    const helpers2Idx = out.indexOf('// ── lib: helpers2 ──');
    const paletteIdx = out.indexOf('// ── lib: palette ──');
    expect(fbmIdx).toBeGreaterThan(-1);
    expect(helpers2Idx).toBeGreaterThan(fbmIdx);
    expect(paletteIdx).toBeGreaterThan(helpers2Idx);
  });

  it('lands the rot2 helper definition in the assembled output', () => {
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: PATTERN_SHADER_INCLUDES,
      libModules,
    });
    expect(out).toContain('mat2 rot2(float a)');
  });
});
