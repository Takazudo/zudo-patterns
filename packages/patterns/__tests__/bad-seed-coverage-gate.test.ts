/**
 * Bad-seed coverage gate (pgen#3357 / pgen#3362).
 *
 * Four Canvas2D generators collapsed toward a blank / near-background canvas for
 * unlucky seeds: seed-randomized params hit degenerate extremes (sub-pixel
 * strokes, too-sparse grids, too-low dot density) that dropped the colored
 * (non-background) area to a few percent of the canvas. The clamps + paramDef
 * `min` bumps in this PR raise that floor.
 *
 * This is a mechanical regression gate (project lesson P13: prefer mechanical
 * gates over prose). If a future edit removes/weakens a clamp, the pinned
 * degenerate seeds drop back below their floor and this test fails.
 *
 * Why these particular seeds (not the issue's `sweep-<slug>` placeholders):
 * the degeneracy is RESOLUTION + PALETTE dependent, so the exact seeds quoted in
 * the issue do not reproduce the collapse at this gate's render size/scheme. The
 * seeds below were found by sweeping ~600 seeds per pattern at the gate
 * resolution and picking ones that (a) land low and (b) cross their floor when
 * the clamp is applied. Each was verified to FALL BELOW its floor on the
 * pre-clamp code and to clear it after — i.e. removing the matching clamp makes
 * this gate red. Recorded pre -> post colored fractions are noted per case.
 *
 * Why per-pattern floors (not one 0.15): these are intentionally OPEN/sparse
 * motifs (open-interior frames and bubbles, fine running stitches), so their
 * healthy ink coverage differs a lot (gond medians ~0.37, caption ~0.08). A
 * single floor would either be useless for gond or impossible for caption. Each
 * floor sits above the pre-clamp value and below the post-clamp value for its
 * seed.
 *
 * Per-seed byte-stability within a build is preserved: the in-code clamps are
 * applied AFTER the getParam() draw, so PRNG draw counts are unchanged.
 */

import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import {
  createRandom,
  hashString,
  type ColorScheme,
  type PatternOptions,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { gondDotwork } from '../src/patterns/gond-dotwork.js';
import { kanthaStitch } from '../src/patterns/kantha-stitch.js';
import { angerSpikeBubble } from '../src/patterns/anger-spike-bubble.js';
import { captionBoxFrames } from '../src/patterns/caption-box-frames.js';

// Viewer-scale resolution. The collapse only shows up at full size — a 64x64
// render can still register "non-empty" while the pattern is visually blank.
const W = 1280;
const H = 720;

// High-contrast scheme so "colored" == "the pattern drew geometry here",
// independent of palette luck. palette[0] is the background role; palette[1..7]
// are the foreground pool the generators stroke/fill with.
const SCHEME: ColorScheme = {
  id: 'builtin:coverage-gate',
  name: 'Coverage Gate',
  palette: [
    '#0b0b12', // bg (dark)
    '#e8e8ff',
    '#ff5a5a',
    '#5affa0',
    '#ffd24a',
    '#4ab8ff',
    '#c45aff',
    '#ff9a3a',
  ],
};

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/**
 * Fraction of pixels that differ from the background color by more than a small
 * threshold (captures strokes plus their anti-aliased halo, ignores noise).
 */
function coloredFraction(canvas: ReturnType<typeof createCanvas>, bgHex: string): number {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const [br, bg, bb] = hexToRgb(bgHex);
  const threshold = 12;
  let colored = 0;
  const total = canvas.width * canvas.height;
  for (let i = 0; i < data.length; i += 4) {
    const dr = Math.abs(data[i] - br);
    const dg = Math.abs(data[i + 1] - bg);
    const db = Math.abs(data[i + 2] - bb);
    if (Math.max(dr, dg, db) > threshold) colored++;
  }
  return colored / total;
}

function renderFraction(pattern: PatternGenerator, slug: string): number {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const options: PatternOptions = {
    width: W,
    height: H,
    rand: createRandom(hashString(slug)),
    colorScheme: SCHEME,
  };
  pattern.generate(ctx, options);
  return coloredFraction(canvas, SCHEME.palette[0]);
}

interface GateCase {
  pattern: PatternGenerator;
  name: string;
  /** Degenerate seed the matching clamp rescues. */
  badSeed: string;
  /** Floor that the pre-clamp render falls below and the post-clamp render clears. */
  floor: number;
  /** What goes degenerate at badSeed, for the failure message. */
  degeneracy: string;
  /** Recorded pre -> post colored fraction at badSeed (1280x720, this scheme). */
  prePost: [number, number];
  /** A known-good seed — asserted only to be non-blank (these motifs are sparse). */
  goodSeed: string;
}

const NON_BLANK_FLOOR = 0.03;

const CASES: GateCase[] = [
  {
    pattern: gondDotwork,
    name: 'gond-dotwork',
    badSeed: 'sweep-2', // dotDensity randomizes to 3 (pre) -> clamped/min-bumped to 4
    floor: 0.15,
    degeneracy: 'dot density floor (3 -> 4)',
    prePost: [0.118, 0.188],
    goodSeed: 'diag9-gond-dotwork',
  },
  {
    pattern: kanthaStitch,
    name: 'kantha-stitch',
    badSeed: 'sweep-14', // rowGap=5 -> lineWidth 0.8px (sub-pixel) floored to 1px
    floor: 0.185,
    degeneracy: 'sub-pixel stitch lineWidth floor (0.8 -> 1)',
    prePost: [0.178, 0.205],
    goodSeed: 'diag9-kantha-stitch',
  },
  {
    pattern: angerSpikeBubble,
    name: 'anger-spike-bubble',
    badSeed: 's100', // sparse large cells + barbLength min bumped 0.092 -> 0.13
    floor: 0.094,
    degeneracy: 'barb length min bump (0.08 -> 0.12)',
    prePost: [0.089, 0.104],
    goodSeed: 'diag9-anger-spike-bubble',
  },
  {
    pattern: captionBoxFrames,
    name: 'caption-box-frames',
    badSeed: 'sweep-47', // few big boxes + outline min bumped 0.015 -> 0.03 (frame weight doubles)
    floor: 0.04,
    degeneracy: 'frame weight min bump (0.015 -> 0.03) + lineW floor (1 -> 2)',
    prePost: [0.029, 0.052],
    goodSeed: 'diag9-caption-box-frames',
  },
];

describe(`bad-seed coverage gate (${W}x${H})`, () => {
  for (const c of CASES) {
    it(`${c.name}: rescued degenerate seed "${c.badSeed}" clears floor ${c.floor} (${c.degeneracy})`, () => {
      const frac = renderFraction(c.pattern, c.badSeed);
      expect(
        frac,
        `${c.name} @ ${c.badSeed}: colored fraction ${frac.toFixed(4)} below floor ${c.floor} ` +
          `(pre/post-clamp baseline ${c.prePost[0]}/${c.prePost[1]}). The ${c.degeneracy} clamp ` +
          `likely regressed.`,
      ).toBeGreaterThanOrEqual(c.floor);
    });

    it(`${c.name}: good seed "${c.goodSeed}" renders non-blank`, () => {
      const frac = renderFraction(c.pattern, c.goodSeed);
      expect(frac).toBeGreaterThanOrEqual(NON_BLANK_FLOOR);
    });
  }
});
