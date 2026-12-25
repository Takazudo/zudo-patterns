/**
 * orb-lattice.ts — dense offset sphere lattice with bright speculars
 *
 * GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647.
 *
 * A hex-style (odd-row-offset) lattice of analytically-shaded 3D spheres with
 * tight bright specular highlights. Each sphere is shaded with no raymarch:
 * inside its circle z = sqrt(1 - r^2), normal N = (x, y, z), Lambert + a
 * high-exponent specular. The whole lattice drifts horizontally driven by the
 * modulatable `shiftPhase` param — the shader contains NO time math.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'orb-lattice';

const TWO_PI = Math.PI * 2;

// Base cell size at granularity 1. Smaller than orb-grid-bob for a denser look.
const BASE_CELL = 80;

const LIGHT: [number, number, number] = [
  0.4082482904638631,
  0.4082482904638631,
  0.8164965809277261,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'radius',
    label: 'Sphere Radius',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.95,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Horizontal lattice shift in pixels. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -300,
    max: 300,
    step: 1,
    defaultValue: 0,
  },
  // ── Structural slider ─────────────────────────────────────────────────────
  // Specular highlight tightness (the pow exponent). Higher = smaller, sharper
  // speculars. Default 48 ≡ old constant. seedRandomize:false ⇒ 0 PRNG draws,
  // not modulatable (structural material property).
  {
    type: 'slider',
    key: 'specPower',
    label: 'Specular Tightness',
    min: 4,
    max: 128,
    step: 1,
    defaultValue: 48,
  },
  // ── B-type granularity = lattice density ──────────────────────────────────
  granularityParam(),
];

/**
 * A sawtooth LFO at rate=1 sweeps shiftPhase one full BASE_CELL span per loop,
 * scrolling the lattice continuously. Integer rate ⇒ seamless 4s loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_CELL],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared sphere-shading math (must match orb-lattice.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

function shadeSphere(px: number, py: number, specPower: number): number {
  const r2 = px * px + py * py;
  if (r2 > 1) return -1;
  const z = Math.sqrt(Math.max(0, 1 - r2));
  const diff = Math.max(0, px * LIGHT[0] + py * LIGHT[1] + z * LIGHT[2]);
  let hx = LIGHT[0];
  let hy = LIGHT[1];
  let hz = LIGHT[2] + 1;
  const hlen = Math.sqrt(hx * hx + hy * hy + hz * hz);
  hx /= hlen;
  hy /= hlen;
  hz /= hlen;
  const ndoth = Math.max(0, px * hx + py * hy + z * hz);
  const spec = Math.pow(ndoth, specPower);
  return 0.12 + 0.7 * diff + 0.9 * spec;
}

// scheme-mode: indexed — sphere brightness maps across palette[1..7]
export const orbLattice: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orb Lattice',
  description: 'Dense hex-offset lattice of shaded spheres with bright speculars',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel sphere shading + lattice math, moderate ALU.
  perfScore: {
    reference: { isolated_p75_ms: 6.5, composite_4_p75_ms: 13.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orb-lattice.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radius = getParam(options, paramDefs, 'radius');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
      const specPower = getParam(options, paramDefs, 'specPower');
      // The lattice now works in CELL units (1 unit = one BASE_CELL at
      // granularity 1) so the granularity zoom can be anchored about the canvas
      // center — see the .frag "Granularity Root Point" block. u_baseCell is the
      // pixel→cell normaliser (the pre-granularity cell pitch); u_latticeScale is
      // the folded scale (= granularity in cell space) and u_baseLatticeScale is
      // its pre-granularity value (1). Uploaded with the SAME Math.fround order
      // as centeredCoord() so the u_modActive==0.0 static branch byte-matches
      // generate(). At granularity=1, u_latticeScale === u_baseLatticeScale and
      // the recenter term vanishes (identity-at-1).
      return {
        u_baseCell: BASE_CELL, // pixel→cell normaliser (pre-granularity pitch)
        u_latticeScale: Math.fround(granularity), // folded lattice scale (cells)
        u_baseLatticeScale: 1, // pre-granularity lattice scale, for center anchor
        u_radius: radius,
        u_shiftPhase: shiftPhase,
        u_specPower: specPower,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const radiusParam = getParam(options, paramDefs, 'radius');
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
    const specPower = getParam(options, paramDefs, 'specPower');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Work in CELL units (1 unit = one BASE_CELL at granularity 1). The lattice
    // coordinate is anchored about the canvas CENTER via centeredCoord so the
    // granularity knob scales the lattice symmetrically instead of growing it out
    // of the top-left corner. centeredCoord folds the (g−1)-shaped recenter in
    // the SAME float32 order as the .frag GPU idiom; with minDim=BASE_CELL and
    // baseScale=1 it returns the centered cell coordinate, and at granularity=1
    // reduces to (pos/BASE_CELL) exactly. shiftPhase (pixels) is added to x
    // BEFORE normalising — it scrolls the lattice past the fixed center.
    // denom is the unit-disc half-extent in cell units (radius * 0.5).
    const fr = Math.fround;
    const denom = radiusParam * 0.5;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx: gx, wy: gy } = centeredCoord(
          x + shiftPhase,
          y,
          width,
          height,
          BASE_CELL,
          1,
          granularity,
        );

        const row = Math.floor(gy);
        const rowOffset = (((row % 2) + 2) % 2) * 0.5;
        const col = Math.floor(gx - rowOffset);
        const cellCenterX = col + rowOffset + 0.5;
        const cellCenterY = row + 0.5;

        const relX = fr(fr(gx - cellCenterX) / denom);
        const relY = fr(fr(gy - cellCenterY) / denom);

        const lit = shadeSphere(relX, relY, specPower);

        let r: number;
        let g: number;
        let b: number;
        if (lit < 0) {
          [r, g, b] = colors[0];
        } else {
          const v = Math.max(0, Math.min(1, lit));
          const bucketF = Math.floor(v * 7);
          const bucket = 1 + Math.max(0, Math.min(6, bucketF));
          [r, g, b] = colors[bucket];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
