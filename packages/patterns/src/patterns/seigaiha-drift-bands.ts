/**
 * seigaiha-drift-bands.ts — stacked seigaiha arc bands drifting upward (animated GLSL pattern)
 *
 * Batch 280 — waves-scallops +5 (animated).
 *
 * Stacked rows ("bands") of seigaiha concentric arcs. A host-resolved phase
 * param (`driftPhase`) shifts the vertical band coordinate, so the whole stack
 * drifts upward like a rising tide of waves. The shader contains NO time math —
 * `driftPhase` is host-resolved per frame (default 0 ⇒ static output matching
 * the CPU u_modActive==0.0 branch).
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
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'seigaiha-drift-bands';

const PALETTE_SIZE = 8;

// Base band height in pixels at granularity 1. Folded with granularity into
// u_band (smaller bands when granularity grows).
const BASE_BAND = 70;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Vertical drift offset (in band-heights) added to the band coordinate.
  // Host runs resolveModulatedParams BEFORE buildUniforms/generate(); this
  // already holds the per-frame value. Default MUST be 0 (Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ─────────────────────────────────────────────────────
  // Number of concentric arc rings per band.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps driftPhase across exactly one band-height per 4s loop
 * (depth = 1 band), so the stack drifts one full band upward and wraps
 * seamlessly (`loopable: true`). Integer rate = whole cycle over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — arc rings cycle through palette[0..7]
export const seigaihaDriftBands: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Seigaiha Drift Bands',
  description: 'Stacked seigaiha arc bands drifting upward like rising waves',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + a couple floor()/mod per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./seigaiha-drift-bands.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const rings = getParam(options, paramDefs, 'rings');

      const band = Math.fround(BASE_BAND / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_band: band,
        u_rings: rings,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = getParam(options, paramDefs, 'rings');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const band = Math.fround(BASE_BAND / granularity);
    const colW = band;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = y / band + driftPhase;
      const bandIdx = Math.floor(gy);
      const cy = bandIdx * band - driftPhase * band;

      for (let x = 0; x < width; x++) {
        const gx = x / colW;
        const col = Math.floor(gx + 0.5);
        const cx = col * colW;

        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy) / band;

        const ringRaw = Math.floor(dist * rings);
        const bucket = ((ringRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
