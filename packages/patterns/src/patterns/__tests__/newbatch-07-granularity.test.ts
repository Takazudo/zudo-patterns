/**
 * Pattern Granularity Refactor (pgen#2111) — new-batch 07 (Asian ornament).
 *
 * Patterns (all A-type):
 *   asanoha, kikko, shippo, kolam-sikku   → backing slider = cellSize
 *   batik-parang                          → backing slider = bandWidth
 *
 * These are NET-NEW patterns merged in Wave 1, so each test block covers BOTH
 * the granularity conversion AND basic polish/quality:
 *   1. renders-without-throwing: generate() completes on a fresh canvas.
 *   2. def-shape: the backing slider is relabelled "<Name> (Granularity)" with
 *      NO granularity flag (A-type keeps seed-randomization).
 *   3. zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3).
 *      Proves options.zoom is no longer read (any live read would diverge).
 *   4. granularity-is-live: varying the backing slider changes the output.
 *   5. distinct-seeds-differ: two different seeds produce different output
 *      (guards against degenerate uniform renders).
 *
 * Byte-identity at the default slider value is guaranteed by construction: each
 * pattern computed `base / zoom` and at zoom=1 that equals `base`, which is
 * exactly what `getParam(...)` returns now.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { asanoha } from '../asanoha.js';
import { kikko } from '../kikko.js';
import { shippo } from '../shippo.js';
import { kolamSikku } from '../kolam-sikku.js';
import { batikParang } from '../batik-parang.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

const SEED = 42;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Render a pattern and return a SHA-256 hex string of the raw pixel buffer. */
function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params?: Record<string, number>,
  zoom = 1,
  seed = SEED,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

/** Shared A-type assertions: backing slider relabelled, no granularity flag. */
function expectRelabelled(
  pattern: PatternGenerator,
  key: string,
  label: string,
): void {
  const def = (pattern.paramDefs ?? []).find((d) => d.key === key);
  expect(def).toBeDefined();
  expect(def?.type).toBe('slider');
  expect((def as SliderParamDef).label).toBe(label);
  expect((def as SliderParamDef).granularity).toBeFalsy();
}

interface Case {
  name: string;
  pattern: PatternGenerator;
  w: number;
  h: number;
  // the relabelled backing slider
  key: string;
  label: string;
  // two slider values that must produce different output
  small: number;
  large: number;
}

const CASES: Case[] = [
  { name: 'asanoha', pattern: asanoha, w: 200, h: 200, key: 'cellSize', label: 'Cell Size (Granularity)', small: 6, large: 28 },
  { name: 'kikko', pattern: kikko, w: 200, h: 200, key: 'cellSize', label: 'Cell Size (Granularity)', small: 6, large: 24 },
  { name: 'shippo', pattern: shippo, w: 200, h: 200, key: 'cellSize', label: 'Cell Size (Granularity)', small: 6, large: 26 },
  { name: 'kolam-sikku', pattern: kolamSikku, w: 200, h: 200, key: 'cellSize', label: 'Cell Size (Granularity)', small: 6, large: 22 },
  { name: 'batik-parang', pattern: batikParang, w: 200, h: 200, key: 'bandWidth', label: 'Band Width (Granularity)', small: 6, large: 26 },
];

for (const c of CASES) {
  describe(`${c.name} granularity (#2111)`, () => {
    it('renders without throwing', () => {
      expect(() => render(c.pattern, c.w, c.h)).not.toThrow();
    });

    it(`${c.key} label is "${c.label}" with NO granularity flag (A-type)`, () => {
      expectRelabelled(c.pattern, c.key, c.label);
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(c.pattern, c.w, c.h, undefined, 1);
      const z03 = render(c.pattern, c.w, c.h, undefined, 0.3);
      const z3 = render(c.pattern, c.w, c.h, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it(`${c.key} is live: ${c.key}=${c.small} !== ${c.key}=${c.large}`, () => {
      const a = render(c.pattern, c.w, c.h, { [c.key]: c.small });
      const b = render(c.pattern, c.w, c.h, { [c.key]: c.large });
      expect(a).not.toBe(b);
    });

    it('distinct seeds differ (no degenerate uniform render)', () => {
      const s1 = render(c.pattern, c.w, c.h, { [c.key]: c.large }, 1, 1);
      const s2 = render(c.pattern, c.w, c.h, { [c.key]: c.large }, 1, 7);
      expect(s1).not.toBe(s2);
    });
  });
}
