/**
 * bokeh-lantern-drift.ts — animated GLSL pattern: drifting defocused lanterns
 *
 * Foundations family, animated. Large, soft out-of-focus bokeh discs (like
 * paper lanterns seen through a defocused lens) scattered on a dark field,
 * slowly drifting upward and gently swaying. Distinct from firefly-drift: these
 * are big, low-count, soft-edged discs with bright rims, not tiny twinkling
 * points. Motion comes from a host-resolved `driftPhase`; NO time math in the
 * shader.
 *
 * CPU/GPU parity is STRUCTURAL (not bit-exact) — same as firefly-drift: the CPU
 * uses a sine hash, the GPU uses its highp iqint1 hash22() and folds the
 * runtime-only u_seed. Appearance + motion match; exact disc coords do not.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'bokeh-lantern-drift';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

// Base lanterns-per-axis of the implicit hash grid. Count is gridDim^2;
// granularity scales gridDim so higher granularity packs more, smaller discs.
const BASE_GRID_DIM = 4;

const paramDefs: ParamDef[] = [
  // Disc radius as a fraction of the smaller canvas dimension. Larger → softer,
  // more overlapping bokeh.
  {
    type: 'slider',
    key: 'discRadius',
    label: 'Disc Radius',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.2,
  },
  // Brightness of the disc rim relative to its centre (defocus look).
  {
    type: 'slider',
    key: 'rimBoost',
    label: 'Rim Boost',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  // How far each lantern sways from its upward drift line.
  {
    type: 'slider',
    key: 'swayAmount',
    label: 'Sway Amount',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.06,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global drift phase in radians. Host pre-resolves modulation; NO time math in
  // the shader. Default MUST be 0 (neutral = static output, lanterns at home).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps driftPhase over one full cycle per 4s
 * loop. Every lantern's drift + sway uses cos/sin of (driftPhase + offset) so
 * the field returns exactly to its start at the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Deterministic [0,1) hash of two floats — CPU sine hash (structural parity). */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: semantic — dark bg + soft fg lantern discs additively blended
export const bokehLanternDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bokeh Lantern Drift',
  description: 'Large soft defocused lantern discs drifting upward on a dark field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel loop over a 5x5 lantern neighbourhood with soft
  // disc falloff + rim term and additive accumulation.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./bokeh-lantern-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const discRadius = getParam(options, paramDefs, 'discRadius');
      const rimBoost = getParam(options, paramDefs, 'rimBoost');
      const swayAmount = getParam(options, paramDefs, 'swayAmount');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_baseGridDim: BASE_GRID_DIM,
        u_discRadius: discRadius / granularity, // granularity folded into disc size
        u_rimBoost: rimBoost,
        u_swayAmount: swayAmount / granularity,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const minDim = Math.min(width, height);
    const discRadiusPx = (getParam(options, paramDefs, 'discRadius') / granularity) * minDim;
    const rimBoost = getParam(options, paramDefs, 'rimBoost');
    const swayPx = (getParam(options, paramDefs, 'swayAmount') / granularity) * minDim;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    type Lantern = {
      x: number;
      y: number;
      r: number;
      g: number;
      b: number;
      offset: number;
    };
    const lanterns: Lantern[] = [];
    // Anchor the lattice about the canvas center (granularity root point):
    // homeUV = (cell + h) / gridDim. At granularity=1 gridDim == BASE_GRID_DIM.
    for (let cy = -2; cy <= gridDim + 1; cy++) {
      for (let cx = -2; cx <= gridDim + 1; cx++) {
        const hx = hash21(cx + 0.5, cy + 1.3);
        const hy = hash21(cx + 2.1, cy + 0.7);
        const ho = hash21(cx + 3.7, cy + 5.2);
        const hc = hash21(cx + 7.3, cy + 2.9);
        const homeX = ((cx + hx) / gridDim) * width;
        const homeY = ((cy + hy) / gridDim) * height;
        const colorIdx = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
        const [r, g, b] = colors[colorIdx];
        lanterns.push({ x: homeX, y: homeY, r, g, b, offset: ho * TWO_PI });
      }
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Pre-compute each lantern's drifted position.
    const px: number[] = [];
    const py: number[] = [];
    for (let i = 0; i < lanterns.length; i++) {
      const l = lanterns[i];
      const ph = driftPhase + l.offset;
      // Slow upward drift (one canvas-height loop) + gentle horizontal sway.
      const driftY = -((driftPhase / TWO_PI) % 1) * height * 0.3;
      const sway = Math.cos(ph) * swayPx;
      px.push(l.x + sway);
      py.push(l.y + driftY);
    }

    const invR = 1 / discRadiusPx;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let accR = 0;
        let accG = 0;
        let accB = 0;
        for (let i = 0; i < lanterns.length; i++) {
          const dx = x - px[i];
          const dy = y - py[i];
          const dist = Math.sqrt(dx * dx + dy * dy) * invR;
          if (dist < 1) {
            // Soft disc with a brighter rim near the edge (defocus look).
            const body = 1 - dist * dist;
            const rim = Math.pow(dist, 4) * rimBoost;
            const glow = Math.max(0, body + rim) * 0.6;
            const l = lanterns[i];
            accR += l.r * glow;
            accG += l.g * glow;
            accB += l.b * glow;
          }
        }
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, bgR + accR);
        data[idx + 1] = Math.min(255, bgG + accG);
        data[idx + 2] = Math.min(255, bgB + accB);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
