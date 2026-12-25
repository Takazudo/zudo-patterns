/**
 * cosmati-inlay-drift.ts — Cosmati geometric inlay tiles whose palette banding
 * drifts diagonally (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Tiles the canvas with a Cosmatesque inlay motif — concentric square rings
 * inset within each cell. A ring-distance metric (Chebyshev distance to the cell
 * center) is quantized into palette bands. A modulatable motion param (`drift`)
 * is added to the band coordinate along a diagonal so the inlay colors drift.
 * The shader contains NO time math — `drift` is host-resolved per frame.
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

const PATTERN_NAME = 'cosmati-inlay-drift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal drift offset added to the inlay band coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms / generate(), so this already
  // holds the per-frame value. NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Concentric ring count per inlay cell.
  {
    type: 'slider',
    key: 'rings',
    label: 'Inlay Rings',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // Rotation of the per-cell inlay (0 = axis-aligned squares, >0 = diamonds).
  {
    type: 'slider',
    key: 'twist',
    label: 'Inlay Twist',
    min: 0,
    max: 1.57,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full palette band per 4s loop.
 * The band coordinate is mod-PALETTE_SIZE bucketed, so a unit ramp wraps exactly
 * at the bucket boundary → seamless drift. Integer rate guarantees the LFO
 * returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared Cosmati math (must match cosmati-inlay-drift.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Chebyshev ring distance to cell center, with optional twist rotation. */
function inlayMetric(cellX: number, cellY: number, twist: number): number {
  let fx = cellX - Math.floor(cellX) - 0.5;
  let fy = cellY - Math.floor(cellY) - 0.5;
  const c = Math.cos(twist);
  const s = Math.sin(twist);
  const rx = fx * c - fy * s;
  const ry = fx * s + fy * c;
  fx = rx;
  fy = ry;
  // Chebyshev distance traces concentric square rings.
  return Math.max(Math.abs(fx), Math.abs(fy));
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — inlay rings cycle through palette[0..7]
export const cosmatiInlayDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cosmati Inlay Drift',
  description: 'Cosmatesque inlay tiles with drifting palette bands — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cosmati-inlay-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const rings = getParam(options, paramDefs, 'rings');
      const twist = getParam(options, paramDefs, 'twist');
      return {
        u_cells: 5 * granularity, // base 5 inlay cells across, granularity folded
        u_drift: drift,
        u_rings: rings,
        u_twist: twist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 5 * granularity;
    const drift = getParam(options, paramDefs, 'drift');
    const rings = getParam(options, paramDefs, 'rings');
    const twist = getParam(options, paramDefs, 'twist');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const cellX = (x / shortEdge) * cells;

        const m = inlayMetric(cellX, cellY, twist);
        // Quantize ring distance into `rings` bands; add the diagonal drift and a
        // per-cell offset (matches the .frag).
        const cellIdx = Math.floor(cellX) + Math.floor(cellY);
        const band = Math.floor(m * 2.0 * rings) + drift + cellIdx;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
