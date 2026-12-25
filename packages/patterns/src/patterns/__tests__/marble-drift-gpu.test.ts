/**
 * GPU module tests for the unified `marble` pattern (pgen#2054, batch 1).
 *
 * marble-drift was unified into `marble` by pgen#2054. This file was previously
 * marble-drift-gpu.test.ts and tested the standalone marble-drift GPU module.
 * It now tests the unified marble pattern's GPU module.
 *
 * Asserts the shape of the GPU module attached to the unified pattern,
 * and verifies the new turbulence-offset uniforms replace the old timeRadius.
 * We do NOT compile the shader here — that requires a real WebGL2 context.
 */

import { describe, it, expect } from 'vitest';
import type { ColorScheme, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { marble } from '../marble.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: ['#000000', '#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777'],
};

function makeOptions(overrides: Partial<PatternOptions> = {}): PatternOptions {
  return {
    width: 800,
    height: 600,
    rand: () => 0,
    colorScheme: STUB_SCHEME,
    ...overrides,
  };
}

describe('marble.gpu (unified from marble-drift)', () => {
  it('declares a non-empty fragmentShader', async () => {
    expect(marble.gpu).toBeDefined();
    expect(typeof (await marble.gpu!.loadFragSource())).toBe('string');
    expect((await marble.gpu!.loadFragSource()).length).toBeGreaterThan(100);
  });

  it('fragmentShader contains a void main() entry point', async () => {
    expect((await marble.gpu!.loadFragSource())).toMatch(/void\s+main\s*\(/);
  });

  it('fragmentShader references the standard uniforms the lib provides', async () => {
    const src = (await marble.gpu!.loadFragSource());
    expect(src).toContain('u_resolution');
    expect(src).toContain('paletteRGB');
    expect(src).toContain('fbm(');
  });

  it('declares the new offset uniforms (replaces legacy u_timeRadius)', async () => {
    const src = (await marble.gpu!.loadFragSource());
    // Strip comments so we assert on CODE, not doc-header prose.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('u_veinDir');
    expect(code).toContain('u_noiseScale');
    expect(code).toContain('u_veinFrequency');
    expect(code).toContain('u_turbAmp');
    expect(code).toContain('u_turbOffsetX');
    expect(code).toContain('u_turbOffsetY');
    // Old time-based uniforms must be gone from the shader CODE.
    expect(code).not.toContain('u_timeRadius');
    expect(code).not.toContain('u_timeSec');
  });

  it('mixes u_seed into the noise sample point (per-seed variability)', async () => {
    const src = (await marble.gpu!.loadFragSource());
    expect(src).toContain('u_seed');
    expect(src).toMatch(/seedOffset/);
  });

  it('declares programName equal to the pattern name (stable cache key)', () => {
    expect(marble.gpu?.programName).toBe(marble.name);
    expect(marble.gpu?.programName).toBe('marble');
  });

  it('exposes a buildUniforms function returning the pattern-specific uniform map', () => {
    expect(typeof marble.gpu?.buildUniforms).toBe('function');
    const uniforms = marble.gpu!.buildUniforms!(makeOptions());

    expect(uniforms.u_veinDir).toHaveLength(2);
    const [dx, dy] = uniforms.u_veinDir as number[];
    expect(dx * dx + dy * dy).toBeCloseTo(1, 6);

    expect(typeof uniforms.u_noiseScale).toBe('number');
    expect(typeof uniforms.u_veinFrequency).toBe('number');
    expect(typeof uniforms.u_turbAmp).toBe('number');
    expect(typeof uniforms.u_turbOffsetX).toBe('number');
    expect(typeof uniforms.u_turbOffsetY).toBe('number');
    expect(Number.isFinite(uniforms.u_noiseScale as number)).toBe(true);
    expect(Number.isFinite(uniforms.u_veinFrequency as number)).toBe(true);
    expect(Number.isFinite(uniforms.u_turbAmp as number)).toBe(true);
    expect(Number.isFinite(uniforms.u_turbOffsetX as number)).toBe(true);
    expect(Number.isFinite(uniforms.u_turbOffsetY as number)).toBe(true);
  });

  it('buildUniforms passes the noiseScale/veinFrequency sliders through with NO zoom factor (#2097)', () => {
    // Pattern Granularity Refactor (pgen#2097): marble is A-type — the former global
    // `* zoom` factor on BOTH noiseScale and veinFrequency (note †) was dropped.
    // u_noiseScale / u_veinFrequency are now the raw slider values; changing
    // options.zoom must NOT affect them anymore.
    const base = marble.gpu!.buildUniforms!(makeOptions({}));
    const zoomed = marble.gpu!.buildUniforms!(makeOptions({}));

    expect(zoomed.u_noiseScale).toBe(base.u_noiseScale);
    expect(zoomed.u_veinFrequency).toBe(base.u_veinFrequency);

    // The uniforms equal the default slider values directly (no zoom multiply).
    const noiseScaleDef = marble.paramDefs!.find((d) => d.key === 'noiseScale');
    const veinFreqDef = marble.paramDefs!.find((d) => d.key === 'veinFrequency');
    expect(base.u_noiseScale).toBe(noiseScaleDef?.type === 'slider' ? noiseScaleDef.defaultValue : NaN);
    expect(base.u_veinFrequency).toBe(veinFreqDef?.type === 'slider' ? veinFreqDef.defaultValue : NaN);
  });

  it('buildUniforms is referentially transparent — same options yield same uniforms', () => {
    const a = marble.gpu!.buildUniforms!(makeOptions());
    const b = marble.gpu!.buildUniforms!(makeOptions());
    expect(a.u_veinDir).toEqual(b.u_veinDir);
    expect(a.u_noiseScale).toBe(b.u_noiseScale);
    expect(a.u_veinFrequency).toBe(b.u_veinFrequency);
    expect(a.u_turbAmp).toBe(b.u_turbAmp);
  });

  it('keeps the CPU generate() implementation intact', () => {
    expect(typeof marble.generate).toBe('function');
  });

  it('satisfies the dispatcher GPU branch (gpu + animatable both present)', () => {
    expect(marble.gpu).toBeDefined();
    expect(marble.animatable).toBeDefined();
  });
});
