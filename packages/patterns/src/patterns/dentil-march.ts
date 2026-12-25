/**
 * dentil-march.ts — dentil cornice (regular tooth blocks) marching sideways
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Renders the classic dentil cornice: a row of evenly spaced rectangular tooth
 * blocks separated by gaps, under a plain fascia band. A per-pixel metric
 * decides fascia vs. tooth vs. gap and quantizes into palette bands. A
 * modulatable motion param (`march`) translates the dentil row along x so the
 * teeth march. The shader contains NO time math — `march` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'dentil-march';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal march offset (in dentil cells). Host runs resolveModulatedParams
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
  // Tooth width as a fraction of the dentil cell (rest is gap).
  {
    type: 'slider',
    key: 'toothWidth',
    label: 'Tooth Width',
    min: 0.3,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Vertical fraction of the band occupied by the dentil teeth (rest is fascia).
  {
    type: 'slider',
    key: 'toothHeight',
    label: 'Tooth Height',
    min: 0.3,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.6,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `march` across exactly one dentil cell per 4s
 * loop. The cornice repeats with unit cell period, so the sawtooth wraps at the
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
// Shared dentil math (must match dentil-march.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Dentil metric: 0 = fascia band, 1 = tooth block, 2 = gap between teeth.
 * Determined by vertical fascia/tooth split and horizontal tooth/gap split.
 */
function dentilMetric(
  cellX: number,
  ny: number,
  toothWidth: number,
  toothHeight: number,
): number {
  // Top portion (ny < 1 - toothHeight) is the plain fascia band.
  if (ny < 1.0 - toothHeight) return 0;
  const fx = cellX - Math.floor(cellX);
  // Within the tooth zone: tooth if inside toothWidth, else gap.
  return fx < toothWidth ? 1 : 2;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — fascia / tooth / gap map to palette[0..7]
export const dentilMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dentil March',
  description: 'Classical dentil cornice marching sideways — minimal GPU cost',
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
    loadFragSource: () => import('./dentil-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const march = getParam(options, paramDefs, 'march');
      const toothWidth = getParam(options, paramDefs, 'toothWidth');
      const toothHeight = getParam(options, paramDefs, 'toothHeight');
      return {
        u_cells: 10 * granularity, // base 10 dentil cells across, granularity folded
        u_march: march,
        u_toothWidth: toothWidth,
        u_toothHeight: toothHeight,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 10 * granularity;
    const march = getParam(options, paramDefs, 'march');
    const toothWidth = getParam(options, paramDefs, 'toothWidth');
    const toothHeight = getParam(options, paramDefs, 'toothHeight');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y / shortEdge) % 1.0;
      for (let x = 0; x < width; x++) {
        const cellX = (x / shortEdge) * cells + march;

        const part = dentilMetric(cellX, ny, toothWidth, toothHeight);
        // Each tooth advances the palette index so the marching teeth differ.
        const band = part + Math.floor(cellX);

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
