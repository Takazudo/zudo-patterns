/**
 * egg-and-dart-march.ts — egg-and-dart molding marching sideways
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Lays out the classic egg-and-dart molding as a horizontal strip: each cell
 * holds an oval "egg" flanked by "dart" wedges. A per-cell metric (signed
 * distance to the egg oval vs. the dart) is quantized into palette bands. A
 * modulatable motion param (`march`) translates the strip along x so the
 * molding marches. The shader contains NO time math — `march` is host-resolved
 * per frame.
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

const PATTERN_NAME = 'egg-and-dart-march';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal march offset (in molding cells). Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame value.
  // NO time math in the shader. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'march',
    label: 'March',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Egg oval radius within the cell.
  {
    type: 'slider',
    key: 'eggRadius',
    label: 'Egg Radius',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Vertical squash of the egg oval (eggs are taller than wide).
  {
    type: 'slider',
    key: 'eggSquash',
    label: 'Egg Squash',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.75,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `march` across exactly one molding cell per 4s
 * loop. The strip repeats with unit cell period, so the sawtooth wraps at the
 * cell boundary → seamless sideways march. Integer rate guarantees the LFO
 * returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  march: {
    paramKey: 'march',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared egg-and-dart math (must match egg-and-dart-march.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Egg-and-dart metric: combines an oval egg distance with a dart wedge. */
function eggDartMetric(
  cellX: number,
  cellY: number,
  eggRadius: number,
  eggSquash: number,
): number {
  const fx = cellX - Math.floor(cellX) - 0.5;
  const fy = cellY - 0.5;
  // Oval egg signed distance (squashed in y).
  const egg = Math.sqrt(fx * fx + (fy / eggSquash) * (fy / eggSquash)) - eggRadius;
  // Dart wedge near the cell edges (V-shape).
  const dart = Math.abs(fx) - (0.5 - Math.abs(fy)) * 0.5;
  return Math.min(egg, dart);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — molding bands cycle through palette[0..7]
export const eggAndDartMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Egg and Dart March',
  description: 'Classical egg-and-dart molding marching sideways — minimal GPU cost',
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
    loadFragSource: () => import('./egg-and-dart-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const march = getParam(options, paramDefs, 'march');
      const eggRadius = getParam(options, paramDefs, 'eggRadius');
      const eggSquash = getParam(options, paramDefs, 'eggSquash');
      return {
        u_cells: 6 * granularity, // base 6 molding cells across, granularity folded
        u_march: march,
        u_eggRadius: eggRadius,
        u_eggSquash: eggSquash,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 6 * granularity;
    const march = getParam(options, paramDefs, 'march');
    const eggRadius = getParam(options, paramDefs, 'eggRadius');
    const eggSquash = getParam(options, paramDefs, 'eggSquash');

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
        const cellX = (x / shortEdge) * cells + march;

        const m = eggDartMetric(cellX, cellY, eggRadius, eggSquash);
        // Concentric band quantization of the molding metric, offset per cell.
        const band = Math.floor(m * 20.0) + Math.floor(cellX);

        const bucketRaw = band;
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
