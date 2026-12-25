/**
 * Pattern Granularity Refactor (pgen#2096) — flow-particles granularity parity.
 *
 * Adapted from the former `flow-particles-zoom.test.ts`. The global `options.zoom`
 * knob was replaced by a per-pattern `granularity` slider (B-type, M1 flag). The
 * granularity param drives the SAME math the old zoom did:
 *   granularity > 1  → denser grid, smaller discs and orbits
 *   granularity < 1  → sparser grid, larger discs and orbits
 *
 * Default granularity = 1 reproduces the old zoom=1 behaviour exactly (drop-in
 * identity migration). We do NOT compile the shader (requires a real WebGL2
 * context). Instead we assert that `buildUniforms` returns the expected scaled
 * values and that the CPU `generate()` responds to the granularity param.
 */

import { describe, it, expect } from 'vitest';
import type { ColorScheme, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { flowParticles } from '../flow-particles.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: ['#000000', '#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777'],
};

function makeOptions(overrides: Partial<PatternOptions> = {}): PatternOptions {
  return {
    width: 400,
    height: 400,
    rand: () => 0,
    colorScheme: STUB_SCHEME,
    ...overrides,
  };
}

/** Helper: build options with a granularity param value. */
function withGranularity(g: number, overrides: Partial<PatternOptions> = {}): PatternOptions {
  return makeOptions({ params: { granularity: g }, ...overrides });
}

describe('flowParticles — granularity slider exists and is B-type (M1)', () => {
  it('exposes a granularity slider with granularity:true, default 1, range 0.2–5', () => {
    const def = (flowParticles.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    if (def?.type === 'slider') {
      expect(def.granularity).toBe(true);
      expect(def.defaultValue).toBe(1);
      expect(def.min).toBe(0.2);
      expect(def.max).toBe(5);
      expect(def.step).toBe(0.05);
      // Granularity IS (motion-offset) per pgen#2185 carve-out (zoom-breathing profile).
    }
  });
});

describe('flowParticles.gpu.buildUniforms — granularity scaling', () => {
  it('default granularity (param absent → 1) matches granularity=1 explicitly', () => {
    const implicit = flowParticles.gpu!.buildUniforms!(makeOptions());
    const explicit = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    expect(explicit.u_gridDim).toBe(implicit.u_gridDim);
    expect(explicit.u_baseRadius).toBe(implicit.u_baseRadius);
    expect(explicit.u_orbitRadius).toBe(implicit.u_orbitRadius);
  });

  it('GPU u_gridDim scales proportionally with granularity (denser at higher)', () => {
    const base = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    const dense = flowParticles.gpu!.buildUniforms!(withGranularity(2));
    expect(dense.u_gridDim as number).toBeCloseTo((base.u_gridDim as number) * 2, 6);
  });

  it('GPU u_baseRadius shrinks with granularity (smaller discs at higher)', () => {
    const base = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    const dense = flowParticles.gpu!.buildUniforms!(withGranularity(2));
    expect(dense.u_baseRadius as number).toBeCloseTo((base.u_baseRadius as number) / 2, 6);
  });

  it('GPU u_orbitRadius shrinks with granularity (tighter orbits at higher)', () => {
    const base = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    const dense = flowParticles.gpu!.buildUniforms!(withGranularity(2));
    expect(dense.u_orbitRadius as number).toBeCloseTo((base.u_orbitRadius as number) / 2, 6);
  });

  it('default-granularity uniform values are deterministic (referentially transparent)', () => {
    const a = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    const b = flowParticles.gpu!.buildUniforms!(withGranularity(1));
    expect(a.u_gridDim).toBe(b.u_gridDim);
    expect(a.u_baseRadius).toBe(b.u_baseRadius);
    expect(a.u_orbitRadius).toBe(b.u_orbitRadius);
  });

  it('all GPU uniforms are finite at granularity 1 and 3', () => {
    for (const g of [1, 3]) {
      const u = flowParticles.gpu!.buildUniforms!(withGranularity(g));
      expect(Number.isFinite(u.u_gridDim as number)).toBe(true);
      expect(Number.isFinite(u.u_baseRadius as number)).toBe(true);
      expect(Number.isFinite(u.u_orbitRadius as number)).toBe(true);
    }
  });
});

describe('flowParticles CPU generate() — granularity acceptance', () => {
  it('generate() at default granularity does not throw (baseline)', () => {
    const calls: string[] = [];
    const ctx = {
      fillStyle: '',
      fillRect: (..._a: unknown[]) => { calls.push('fillRect'); },
      beginPath: () => { calls.push('beginPath'); },
      arc: (..._a: unknown[]) => { calls.push('arc'); },
      fill: () => { calls.push('fill'); },
    } as unknown as CanvasRenderingContext2D;

    expect(() =>
      flowParticles.generate!(ctx, makeOptions({ timeSec: 0 })),
    ).not.toThrow();
    expect(calls).toContain('fillRect');
    expect(calls).toContain('arc');
  });

  it('granularity=2 draws more particles than granularity=1', () => {
    const makeCtx = () => {
      const calls: string[] = [];
      return {
        calls,
        ctx: {
          fillStyle: '',
          fillRect: (..._a: unknown[]) => { calls.push('fillRect'); },
          beginPath: () => {},
          arc: (..._a: unknown[]) => { calls.push('arc'); },
          fill: () => {},
        } as unknown as CanvasRenderingContext2D,
      };
    };

    const g1 = makeCtx();
    const g2 = makeCtx();

    flowParticles.generate!(g1.ctx, withGranularity(1, { timeSec: 0 }));
    flowParticles.generate!(g2.ctx, withGranularity(2, { timeSec: 0 }));

    const arcs1 = g1.calls.filter((c) => c === 'arc').length;
    const arcs2 = g2.calls.filter((c) => c === 'arc').length;

    // granularity=2 → grid doubles in each dimension → ~4× arcs.
    expect(arcs2).toBeGreaterThan(arcs1);
    expect(arcs2).toBeCloseTo(arcs1 * 4, -1);
  });

  it('default granularity (absent) draws the same particle count as granularity=1', () => {
    const makeCtx = () => {
      const calls: string[] = [];
      return {
        calls,
        ctx: {
          fillStyle: '',
          fillRect: (..._a: unknown[]) => {},
          beginPath: () => {},
          arc: (..._a: unknown[]) => { calls.push('arc'); },
          fill: () => {},
        } as unknown as CanvasRenderingContext2D,
      };
    };
    const implicit = makeCtx();
    const explicit = makeCtx();
    flowParticles.generate!(implicit.ctx, makeOptions({ timeSec: 0 }));
    flowParticles.generate!(explicit.ctx, withGranularity(1, { timeSec: 0 }));
    expect(explicit.calls.length).toBe(implicit.calls.length);
  });
});
