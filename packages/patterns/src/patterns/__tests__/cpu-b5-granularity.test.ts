/**
 * pgen#2103 — CPU B5 granularity refactor tests.
 *
 * Covers all 7 patterns in the B5 workstream:
 *   texture, flow-field, noren (A-type — relabel backing slider)
 *   truchet (A-type — backing slider is gridDivisions, not tileSize per table; FLAG)
 *   flow-lines (B-lin), bouncy-balls (B-geo), ping-pong (B-tmp)
 *
 * FLAG — truchet paramKey mismatch:
 *   The locked table (pgen#2095) lists paramKey "tileSize" for truchet, but the
 *   actual backing slider is "gridDivisions" (tileSize is derived: max(w,h)/gridDivisions).
 *   This mirrors the herringbone/isometric B1 mismatch (brickWidth/cubeSize →
 *   gridDivisions). Real key "gridDivisions" is used; label deviated from table.
 *   Flagged for manager adjudication at merge.
 *
 * Test strategy (relational — no golden hashes, can't run old code here):
 *
 *   (z) zoom ignored — render({zoom:1}) === render({zoom:3}). Primary refactor signal.
 *
 *   (g) granularity changes output (B-type only) — render({gran:1}) !== render({gran:2}).
 *       For animated patterns (bouncy-balls, ping-pong) use a non-zero carrier value
 *       so balls/circles are visible (not blank).
 *
 *   (d) B-type default == granularity:DRAWN — render(undefined) ===
 *       render({granularity: seed-drawn value}). Granularity seed-randomizes now
 *       (pgen#3474); the drawn value must equal the viewer's getEffectiveParams value.
 *
 *   (a) A-type backing slider changes output — relabelled slider still drives the pattern.
 *
 *   (m) B-type param shape — granularity:true, min 0.2, max 5, step 0.05, default 1,
 *       NOT (motion-offset).
 *
 *   (s) B-type IS seed-randomized (pgen#3474) — getEffectiveParams draws an in-range,
 *       seed-varying value (formerly pinned to 1).
 *
 * NOTE: "render == pre-refactor zoom=1" is byte-identical BY CONSTRUCTION (zoom=1 was
 * the identity). The manager's full suite on the merged base provides the authoritative
 * byte-stable baseline.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  type ColorScheme,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { texture } from '../texture.js';
import { truchet } from '../truchet.js';
import { flowField } from '../flow-field.js';
import { flowLines } from '../flow-lines.js';
import { bouncyBalls } from '../bouncy-balls.js';
import { noren } from '../noren.js';
import { pingPong } from '../ping-pong.js';

const SCHEME: ColorScheme = {
  id: 'builtin:test-cpu-b5',
  name: 'Test CPU B5',
  palette: [
    '#1a1a2e',
    '#16213e',
    '#0f3460',
    '#e94560',
    '#533483',
    '#2b9ced',
    '#2ecc71',
    '#f39c12',
  ],
};

const SEED = 42;
const SIZE = 96; // small for speed

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

type PatternGenFn = {
  paramDefs?: import('@takazudo/zudo-patterns-sdk').ParamDef[];
  generate: (ctx: CanvasRenderingContext2D, options: PatternOptions) => void;
};

function render(
  pattern: PatternGenFn,
  zoom: number,
  params?: Record<string, number>,
): string {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width: SIZE,
    height: SIZE,
    rand: createRandom(SEED),
    colorScheme: SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

// ── (z) zoom is now ignored for all B5 patterns ──────────────────────────────
//
// After the refactor, options.zoom no longer affects any B5 pattern's output.
// zoom=1 and zoom=3 with the same seed must produce identical pixels.
// This is the primary regression signal for the refactor.

describe('CPU B5 (#2103): zoom is now ignored (refactor signal)', () => {
  const patterns: [string, PatternGenFn][] = [
    ['texture', texture],
    ['truchet', truchet],
    ['flow-field', flowField],
    ['flow-lines', flowLines],
    ['noren', noren],
    // bouncy-balls and ping-pong at default params render a blank static frame
    // (simPhase=0 / playhead=0 → zero sim steps). Zoom-dead proof at non-zero carrier.
    ['bouncy-balls', bouncyBalls],
    ['ping-pong', pingPong],
  ];

  for (const [name, pattern] of patterns) {
    it(`${name}: zoom=1 === zoom=3 (options.zoom no longer reads through)`, () => {
      const at1 = render(pattern, 1);
      const at3 = render(pattern, 3);
      expect(at1).toBe(at3);
    });
  }

  // For animated patterns, also check with a visible frame to prove the carrier
  // value bypasses zoom — vary zoom while holding the carrier fixed.
  it('bouncy-balls: zoom=1 === zoom=3 with simPhase=1.5 (balls visible)', () => {
    const at1 = render(bouncyBalls, 1, { simPhase: 1.5 });
    const at3 = render(bouncyBalls, 3, { simPhase: 1.5 });
    expect(at1).toBe(at3);
  });

  it('ping-pong: zoom=1 === zoom=3 with playhead=2.0 (circles visible)', () => {
    const at1 = render(pingPong, 1, { playhead: 2.0 });
    const at3 = render(pingPong, 3, { playhead: 2.0 });
    expect(at1).toBe(at3);
  });
});

// ── (m) B-type param shape ────────────────────────────────────────────────────

describe('CPU B5 (#2103): B-type granularity slider shape', () => {
  const bPatterns: [string, PatternGenFn][] = [
    ['flow-lines', flowLines],
    ['bouncy-balls', bouncyBalls],
    ['ping-pong', pingPong],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: granularity slider has correct M1 shape`, () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity');
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const s = def as SliderParamDef;
      expect(s.granularity).toBe(true);
      expect(s.defaultValue).toBe(1);
      expect(s.min).toBeCloseTo(0.2, 5);
      expect(s.max).toBeCloseTo(5, 5);
      expect(s.step).toBeCloseTo(0.05, 5);
      // Granularity IS (motion-offset) per pgen#2185 carve-out (zoom-breathing profile).
    });
  }

  it('flow-lines: label is "Granularity" (B-lin)', () => {
    const def = (flowLines.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef | undefined;
    expect(def?.label).toBe('Granularity');
  });

  it('bouncy-balls: label is "Scale" (B-geo)', () => {
    const def = (bouncyBalls.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef | undefined;
    expect(def?.label).toBe('Scale');
  });

  it('ping-pong: label is "Granularity" (B-tmp)', () => {
    const def = (pingPong.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef | undefined;
    expect(def?.label).toBe('Granularity');
  });
});

// ── (s) B-type IS seed-randomized (pgen#3474) ────────────────────────────────────
//
// pgen#3474: granularity draws one value like any slider — no longer pinned to 1.
// getEffectiveParams returns an in-range value that varies across seeds.

describe('CPU B5 (#2103, #3474): B-type granularity slider IS seed-randomized', () => {
  const bPatterns: [string, PatternGenFn][] = [
    ['flow-lines', flowLines],
    ['bouncy-balls', bouncyBalls],
    ['ping-pong', pingPong],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: getEffectiveParams draws an in-range, seed-varying granularity`, () => {
      const s = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
      const values = new Set<number>();
      for (const seed of [0, 1, 42, 999]) {
        const eff = getEffectiveParams(seed, pattern.paramDefs ?? [], createRandom);
        expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
        expect(eff.granularity).toBeLessThanOrEqual(s.max);
        values.add(eff.granularity);
      }
      expect(values.size).toBeGreaterThan(1);
    });
  }
});

// ── (g) B-type granularity slider actually changes output ─────────────────────

describe('CPU B5 (#2103): B-type granularity slider changes output', () => {
  it('flow-lines: granularity=1 !== granularity=2', () => {
    const base = render(flowLines, 1, { granularity: 1 });
    const zoomed = render(flowLines, 1, { granularity: 2 });
    expect(base).not.toBe(zoomed);
  });

  it('bouncy-balls: granularity=1 !== granularity=2 (simPhase=1.5 for visible frame)', () => {
    // Use non-zero simPhase so balls are visible (simPhase=0 → blank frame).
    const base = render(bouncyBalls, 1, { granularity: 1, simPhase: 1.5 });
    const scaled = render(bouncyBalls, 1, { granularity: 2, simPhase: 1.5 });
    expect(base).not.toBe(scaled);
  });

  it('ping-pong: granularity=1 !== granularity=2 (playhead=2.0 for visible frame)', () => {
    // Use non-zero playhead so circles are visible (playhead=0 → blank envelope).
    const base = render(pingPong, 1, { granularity: 1, playhead: 2.0 });
    const scaled = render(pingPong, 1, { granularity: 2, playhead: 2.0 });
    expect(base).not.toBe(scaled);
  });
});

// ── (d) B-type: default render === explicit granularity=DRAWN (pgen#3474) ────────
//
// pgen#3474: with granularity omitted, generate()'s randomizeDefaults DRAWS it (no
// longer pinned to 1). render(undefined) === render({granularity: drawn}) where
// `drawn` is the viewer's getEffectiveParams value from the same seed — the
// CPU↔viewer parity proof.

describe('CPU B5 (#2103, #3474): B-type default == explicit granularity=DRAWN', () => {
  const bPatterns: [string, PatternGenFn][] = [
    ['flow-lines', flowLines],
    ['bouncy-balls', bouncyBalls],
    ['ping-pong', pingPong],
  ];

  for (const [name, pattern] of bPatterns) {
    it(`${name}: no params === { granularity: seed-drawn value }`, () => {
      const drawn = getEffectiveParams(SEED, pattern.paramDefs ?? [], createRandom).granularity;
      const noParam = render(pattern, 1, undefined);
      const explicit = render(pattern, 1, { granularity: drawn });
      expect(noParam).toBe(explicit);
    });
  }
});

// ── (a) A-type: relabelled backing slider still drives the pattern ────────────

describe('CPU B5 (#2103): A-type backing slider still drives the pattern', () => {
  it('texture: scale=1 !== scale=8', () => {
    const fine = render(texture, 1, { scale: 1 });
    const coarse = render(texture, 1, { scale: 8 });
    expect(fine).not.toBe(coarse);
  });

  it('truchet: gridDivisions=6 !== gridDivisions=20', () => {
    // FLAG: table paramKey was "tileSize" but real backing slider is "gridDivisions".
    const fine = render(truchet, 1, { gridDivisions: 6 });
    const coarse = render(truchet, 1, { gridDivisions: 20 });
    expect(fine).not.toBe(coarse);
  });

  it('flow-field: noiseScale=0.001 !== noiseScale=0.009', () => {
    const fine = render(flowField, 1, { noiseScale: 0.001 });
    const coarse = render(flowField, 1, { noiseScale: 0.009 });
    expect(fine).not.toBe(coarse);
  });

  it('noren: stripDensity=20 !== stripDensity=70 (swayPhase=0 static frame)', () => {
    const fine = render(noren, 1, { stripDensity: 20 });
    const coarse = render(noren, 1, { stripDensity: 70 });
    expect(fine).not.toBe(coarse);
  });
});

// ── A-type label assertions ───────────────────────────────────────────────────

describe('CPU B5 (#2103): A-type backing slider relabelling', () => {
  it('texture: scale label is "Scale (Granularity)" and has NO granularity flag', () => {
    const def = (texture.paramDefs ?? []).find((d) => d.key === 'scale') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.label).toBe('Scale (Granularity)');
    expect(def?.granularity).toBeFalsy();
  });

  it('truchet: gridDivisions label is "Grid Divisions (Granularity)" and has NO granularity flag (FLAG: table said tileSize)', () => {
    // FLAG: locked table listed paramKey "tileSize" but actual slider is "gridDivisions".
    // Real key kept; label deviates from table. Flagged for manager adjudication at merge.
    const def = (truchet.paramDefs ?? []).find((d) => d.key === 'gridDivisions') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.label).toBe('Grid Divisions (Granularity)');
    expect(def?.granularity).toBeFalsy();
  });

  it('flow-field: noiseScale label is "Noise Scale (Granularity)" and has NO granularity flag', () => {
    const def = (flowField.paramDefs ?? []).find((d) => d.key === 'noiseScale') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.label).toBe('Noise Scale (Granularity)');
    expect(def?.granularity).toBeFalsy();
  });

  it('noren: stripDensity label is "Strip Density (Granularity)" and has NO granularity flag', () => {
    const def = (noren.paramDefs ?? []).find((d) => d.key === 'stripDensity') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.label).toBe('Strip Density (Granularity)');
    expect(def?.granularity).toBeFalsy();
  });
});
