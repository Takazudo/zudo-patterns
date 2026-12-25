/**
 * rolling-scallop-tide.ts — staggered scallop scales rolling sideways (animated GLSL pattern)
 *
 * Batch 280 — waves-scallops +5 (animated).
 *
 * Seigaiha-style overlapping semicircle scales on a staggered lattice. A
 * host-resolved phase param (`rollPhase`) shifts the column coordinate sideways,
 * so the whole field of scales rolls like an incoming tide. The shader contains
 * NO time math — `rollPhase` is host-resolved per frame (default 0 ⇒ static
 * output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'rolling-scallop-tide';

const PALETTE_SIZE = 8;

// Base scallop radius in pixels at granularity 1. Folded with granularity into
// u_scale (smaller scales when granularity grows).
const BASE_RADIUS = 64;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal roll offset (in scale-widths) added to the column coordinate.
  // Host runs resolveModulatedParams BEFORE buildUniforms/generate(); this
  // already holds the per-frame value. Default MUST be 0 (Convention 2).
  {
    type: 'slider',
    key: 'rollPhase',
    label: 'Roll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ─────────────────────────────────────────────────────
  // Number of concentric rings per scale.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps rollPhase across exactly one scale-width per 4s loop
 * (depth = 1 column), so the scales roll one full period sideways and wrap
 * seamlessly (`loopable: true`). Integer rate = whole cycle over the loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rollPhase: {
    paramKey: 'rollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — rings cycle through palette[0..7]
export const rollingScallopTide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rolling Scallop Tide',
  description: 'Staggered seigaiha scales rolling sideways like an incoming tide',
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
    loadFragSource: () => import('./rolling-scallop-tide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rollPhase = getParam(options, paramDefs, 'rollPhase');
      const rings = getParam(options, paramDefs, 'rings');

      const scale = Math.fround(BASE_RADIUS / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_scale: scale,
        u_rings: rings,
        u_rollPhase: rollPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = getParam(options, paramDefs, 'rings');
    const rollPhase = getParam(options, paramDefs, 'rollPhase');

    const scale = Math.fround(BASE_RADIUS / granularity);
    const colW = scale;
    const rowH = scale * 0.5;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fy = y / rowH;
      const row = Math.floor(fy);
      const rowOffset = (((row % 2) + 2) % 2) * 0.5;

      for (let x = 0; x < width; x++) {
        const fx = x / colW + rollPhase + rowOffset;
        const col = Math.floor(fx + 0.5);
        const cx = (col - rowOffset - rollPhase) * colW;
        const cy = row * rowH;

        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy) / scale;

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
