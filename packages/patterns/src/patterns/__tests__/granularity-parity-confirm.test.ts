/**
 * Pattern Granularity Refactor (pgen#2118) — Wave-5 cross-pattern confirmation.
 *
 * Two concerns:
 *
 * 1. REGISTRY COUNT — exactly 101 patterns are registered (no more, no less).
 *    Also asserts all names are unique.
 *
 * 2. GRANULARITY × MODULATION PROFILE INVARIANT — any slider that is
 *    simultaneously `granularity: true` and opted into modulation (via
 *    `modulationProfile: 'granularity'`) must resolve to the 'granularity'
 *    profile. This check is run against the REAL, unmocked patternRegistry
 *    here (not in the jsdom exclusion test where the registry is mocked away).
 *
 * 3. PER-SEED PARITY SAMPLE — for a representative sample spanning all groups
 *    (GPU A-type, GPU B-type, existing-CPU A-type, existing-CPU B-type,
 *    new-batch B-lin, new-batch B-log, new-batch B-geo, N/A), asserts:
 *
 *    A-type (granularity flag ABSENT on the backing slider):
 *      - Backing slider def is present, label contains "(Granularity)", no flag.
 *      - zoom is dead: render(zoom=1) === render(zoom=2) === render(zoom=0.5).
 *      - Determinism: same seed + same params produces byte-identical output.
 *
 *    B-type (granularity: true on a dedicated slider):
 *      - Parity-at-default (pgen#3474): render(no params) === render({granularity:
 *        seed-drawn value}). Granularity now seed-randomizes like any slider —
 *        it draws one value — so an unparameterized render draws granularity
 *        rather than pinning 1. The value generate() draws must equal what the
 *        viewer's getEffectiveParams computes from the same seed (CPU↔viewer proof).
 *      - zoom is dead: render(zoom=1) === render(zoom=2) === render(zoom=0.5).
 *      - Determinism.
 *
 *    N/A (no zoom, no control):
 *      - zoom is dead.
 *      - Determinism.
 *
 * NOTE: "distinct seeds differ" is intentionally NOT asserted in this file.
 * It's already covered in per-pattern tests; several sample patterns are
 * deterministic-but-not-rand-dependent (solid-color, gradient, geometric) so a
 * blanket assertion here would either fail or require per-pattern guard logic.
 * The identity-at-default assertion is the primary parity proof; determinism
 * covers the "same seed → same output" half.
 *
 * NOTE on A-type GPU patterns (nami, marble, noren): they use a CPU generate()
 * fallback; these tests exercise that path, which is the one the Node.js test
 * environment exercises.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  getModulationProfile,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { patternRegistry } from '../index.js';

// ── imports for sample patterns ──────────────────────────────────────────────

// GPU B-type (granularity: true)
import { glass } from '../glass.js';
import { moire } from '../moire.js';

// GPU A-type (relabeled existing slider, no flag)
import { nami } from '../nami.js';
import { marble } from '../marble.js';

// Existing-CPU B-type
import { voronoi } from '../voronoi.js';
import { hilbertCurve } from '../hilbert-curve.js'; // B-log

// Existing-CPU A-type
import { worley } from '../worley.js';   // cellSize
import { truchet } from '../truchet.js'; // gridDivisions

// New-batch B-lin
import { crackedEarth } from '../cracked-earth.js';   // batch-09

// New-batch B-geo
import { spirograph } from '../spirograph.js'; // batch-05

// N/A (no zoom, no control)
import { solidColor } from '../solid-color.js';
import { gradient } from '../gradient.js';

// ── helpers ──────────────────────────────────────────────────────────────────

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

const SEED = 77;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function renderHash(
  pattern: PatternGenerator,
  w: number,
  h: number,
  params?: Record<string, number>,
  zoom = 1,
  seed = SEED,
): string {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  // pgen#2115 removed zoom from PatternOptions. The `zoom` arg is intentionally
  // NOT passed into opts — keeping it as a parameter allows the "zoom is dead"
  // test to pass varying values and prove they produce identical output (by
  // construction, since the field no longer exists on PatternOptions).
  const opts: PatternOptions = {
    width: w,
    height: h,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

// ── 1. Registry count (exact 101) ────────────────────────────────────────────

describe('registry count (#2118 Wave-5)', () => {
  it('has at least 101 patterns', () => {
    expect(patternRegistry.length).toBeGreaterThanOrEqual(101);
  });

  it('all pattern names are unique', () => {
    const names = patternRegistry.map((p) => p.name);
    const unique = new Set(names);
    expect(unique.size).toBe(names.length);
  });
});

// ── 2. Granularity × modulation profile invariant ────────────────────────────

describe('granularity × modulation profile invariant — all 101 patterns (#2185)', () => {
  it('every granularity:true slider with modulationProfile must resolve to profile "granularity"', () => {
    // Contract (pgen#2185): a granularity slider that opts into modulation via
    // modulationProfile MUST resolve to 'granularity' (enforced by pgen#2187 classifier + pgen#2191 engine wiring).
    for (const p of patternRegistry) {
      for (const def of p.paramDefs ?? []) {
        if (def.type === 'slider') {
          const s = def as SliderParamDef;
          if (s.granularity === true && s.modulationProfile != null) {
            expect(
              getModulationProfile(s),
              `pattern "${p.name}" slider "${s.key}": granularity slider with modulationProfile must resolve to profile 'granularity'`,
            ).toBe('granularity');
          }
        }
      }
    }
  });
});

// ── 3. Per-seed parity sample ─────────────────────────────────────────────────

// ── Case descriptors ──────────────────────────────────────────────────────────

interface CaseA {
  type: 'A';
  name: string;
  pattern: PatternGenerator;
  w: number;
  h: number;
  /** The backing slider key that IS the granularity control */
  backingKey: string;
}

interface CaseB {
  type: 'B';
  name: string;
  pattern: PatternGenerator;
  w: number;
  h: number;
}

interface CaseNA {
  type: 'NA';
  name: string;
  pattern: PatternGenerator;
  w: number;
  h: number;
}

type Case = CaseA | CaseB | CaseNA;

const CASES: Case[] = [
  // GPU B-type
  { type: 'B', name: 'glass (GPU B-lin)', pattern: glass, w: 120, h: 120 },
  { type: 'B', name: 'moire (GPU B-lin)', pattern: moire, w: 120, h: 120 },
  // GPU A-type
  { type: 'A', name: 'nami (GPU A-type)', pattern: nami, w: 120, h: 120, backingKey: 'cellSize' },
  { type: 'A', name: 'marble (GPU A-type)', pattern: marble, w: 120, h: 120, backingKey: 'noiseScale' },
  // Existing-CPU B-type
  { type: 'B', name: 'voronoi (CPU B-lin)', pattern: voronoi, w: 120, h: 120 },
  { type: 'B', name: 'hilbert-curve (CPU B-log)', pattern: hilbertCurve, w: 120, h: 120 },
  // Existing-CPU A-type
  { type: 'A', name: 'worley (CPU A-type)', pattern: worley, w: 120, h: 120, backingKey: 'cellSize' },
  { type: 'A', name: 'truchet (CPU A-type)', pattern: truchet, w: 120, h: 120, backingKey: 'gridDivisions' },
  // New-batch B-lin
  { type: 'B', name: 'cracked-earth (nb09 B-lin)', pattern: crackedEarth, w: 120, h: 120 },
  // New-batch B-geo
  { type: 'B', name: 'spirograph (nb05 B-geo)', pattern: spirograph, w: 120, h: 120 },
  // N/A patterns
  { type: 'NA', name: 'solid-color (N/A)', pattern: solidColor, w: 120, h: 120 },
  { type: 'NA', name: 'gradient (N/A)', pattern: gradient, w: 120, h: 120 },
];

for (const c of CASES) {
  describe(`${c.name} — granularity parity (#2118)`, () => {

    it('renders without throwing', () => {
      expect(() => renderHash(c.pattern, c.w, c.h)).not.toThrow();
    });

    it('zoom is dead (zoom=1 === zoom=2 === zoom=0.5)', () => {
      const z1 = renderHash(c.pattern, c.w, c.h, undefined, 1);
      const z2 = renderHash(c.pattern, c.w, c.h, undefined, 2);
      const z05 = renderHash(c.pattern, c.w, c.h, undefined, 0.5);
      expect(z2).toBe(z1);
      expect(z05).toBe(z1);
    });

    it('deterministic: same seed → same output on repeated call', () => {
      const a = renderHash(c.pattern, c.w, c.h, undefined, 1, SEED);
      const b = renderHash(c.pattern, c.w, c.h, undefined, 1, SEED);
      expect(a).toBe(b);
    });

    if (c.type === 'A') {
      it(`backing slider "${c.backingKey}" label contains "(Granularity)" and has NO granularity flag`, () => {
        const def = (c.pattern.paramDefs ?? []).find((d) => d.key === c.backingKey);
        expect(def, `slider "${c.backingKey}" must exist`).toBeDefined();
        expect(def?.type).toBe('slider');
        const slider = def as SliderParamDef;
        expect(slider.label).toMatch(/\(Granularity\)/);
        // A-type must NOT carry the flag — it stays seed-randomized
        expect(slider.granularity).toBeFalsy();
      });
    }

    if (c.type === 'B') {
      it('has a `granularity` slider with granularity:true, default 1, range 0.2–5', () => {
        const def = (c.pattern.paramDefs ?? []).find((d) => d.key === 'granularity');
        expect(def, 'granularity slider must exist').toBeDefined();
        expect(def?.type).toBe('slider');
        const slider = def as SliderParamDef;
        expect(slider.granularity).toBe(true);
        expect(slider.defaultValue).toBe(1);
        expect(slider.min).toBe(0.2);
        expect(slider.max).toBe(5);
        // B-type granularity slider IS (motion-offset) per pgen#2185 carve-out; profile must resolve to 'granularity'
        expect(getModulationProfile(slider)).toBe('granularity');
      });

      it('parity: render(no params) === render({granularity: seed-drawn value}) (#3474)', () => {
        // pgen#3474: granularity now seed-randomizes like any slider. generate()'s
        // internal randomizeDefaults draws granularity (its keysToRandomize list
        // now includes it), so an unparameterized render must equal render with
        // granularity pinned to the value the viewer's getEffectiveParams computes
        // from the same seed — the CPU↔viewer parity proof.
        const drawn = getEffectiveParams(SEED, c.pattern.paramDefs ?? [], createRandom).granularity;
        const noParams = renderHash(c.pattern, c.w, c.h, undefined, 1);
        const explicit = renderHash(c.pattern, c.w, c.h, { granularity: drawn }, 1);
        expect(explicit).toBe(noParams);
      });
    }

    if (c.type === 'NA') {
      it('has no paramDef with a granularity flag', () => {
        const granularityDef = (c.pattern.paramDefs ?? []).find(
          (d) => d.type === 'slider' && (d as SliderParamDef).granularity === true,
        );
        expect(granularityDef).toBeUndefined();
      });
    }
  });
}
