/**
 * palmette-shimmer-band.ts — horizontal band of palmettes whose palette banding
 * shimmers (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Lays out a row of palmette fans across the canvas. A radial fan metric per
 * cell selects a palette band; a modulatable phase (`shimmer`) is added to the
 * band coordinate so the palette assignment of each palmette cycles, producing a
 * gilded shimmer that travels across the frieze. The shader contains NO time
 * math — `shimmer` is host-resolved per frame.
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

const PATTERN_NAME = 'palmette-shimmer-band';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Shimmer phase added to the palette band coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms / generate(), so this already
  // holds the per-frame value. NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'shimmer',
    label: 'Shimmer',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of lobes radiating from each palmette base.
  {
    type: 'slider',
    key: 'lobes',
    label: 'Palmette Lobes',
    min: 3,
    max: 15,
    step: 1,
    defaultValue: 9,
  },
  // Radial spread of the fan banding (tighter vs looser palmette rings).
  {
    type: 'slider',
    key: 'spread',
    label: 'Fan Spread',
    min: 2,
    max: 12,
    step: 0.1,
    defaultValue: 6,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `shimmer` across one full palette band per 4s
 * loop. The band coordinate is mod-PALETTE_SIZE bucketed, so a unit ramp wraps
 * exactly at the bucket boundary → seamless shimmer. Integer rate guarantees the
 * LFO returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmer: {
    paramKey: 'shimmer',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared palmette math (must match palmette-shimmer-band.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Radial palmette fan metric in cell space. */
function palmetteMetric(
  cellX: number,
  cellY: number,
  lobes: number,
  spread: number,
): number {
  const fx = cellX - Math.floor(cellX);
  const fy = cellY - Math.floor(cellY);
  const dx = fx - 0.5;
  const fan = Math.atan2(fy, Math.abs(dx) + 1e-4);
  const r = Math.sqrt(dx * dx + fy * fy);
  return fan * lobes + r * spread;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — palmette bands cycle through palette[0..7]
export const palmetteShimmerBand: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Palmette Shimmer Band',
  description: 'Greek palmette frieze with a travelling gilded shimmer — minimal GPU cost',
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
    loadFragSource: () => import('./palmette-shimmer-band.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmer = getParam(options, paramDefs, 'shimmer');
      const lobes = getParam(options, paramDefs, 'lobes');
      const spread = getParam(options, paramDefs, 'spread');
      return {
        u_cells: 7 * granularity, // base 7 cells across, granularity folded
        u_shimmer: shimmer,
        u_lobes: lobes,
        u_spread: spread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 7 * granularity;
    const shimmer = getParam(options, paramDefs, 'shimmer');
    const lobes = getParam(options, paramDefs, 'lobes');
    const spread = getParam(options, paramDefs, 'spread');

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

        const metric = palmetteMetric(cellX, cellY, lobes, spread);
        const band = metric / TWO_PI + shimmer + Math.floor(cellX);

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
