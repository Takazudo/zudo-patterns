/**
 * anthemion-frieze-march.ts — horizontal anthemion (palmette) frieze that marches
 * sideways (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Lays out a horizontal frieze of repeating anthemion fan units. Each pixel maps
 * to a frieze cell coordinate; a fan metric (alternating up/down palmettes with a
 * radial lobe count) selects a palette band. The whole frieze is translated along
 * x by a modulatable motion param (`friezeScroll`), so the band of palmettes
 * appears to march across the canvas. The shader contains NO time math —
 * `friezeScroll` is host-resolved per frame.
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

const PATTERN_NAME = 'anthemion-frieze-march';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal march offset (in frieze cells). Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame value.
  // NO time math in the shader. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'friezeScroll',
    label: 'Frieze March',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of anthemion lobes per palmette fan.
  {
    type: 'slider',
    key: 'lobes',
    label: 'Palmette Lobes',
    min: 3,
    max: 13,
    step: 1,
    defaultValue: 7,
  },
  // Vertical band density of the frieze (rows of detail).
  {
    type: 'slider',
    key: 'bandDensity',
    label: 'Band Density',
    min: 1,
    max: 8,
    step: 0.1,
    defaultValue: 3.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Cells across the canvas width. Folded into cell scale.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps friezeScroll across exactly one frieze cell per
 * 4s loop. Because the frieze repeats with unit cell period, the sawtooth wraps
 * at the cell boundary → seamless sideways march. Integer rate guarantees the
 * LFO returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  friezeScroll: {
    paramKey: 'friezeScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared frieze math (must match anthemion-frieze-march.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Anthemion fan metric: alternating up/down palmette lobes in cell space. */
function anthemionMetric(cellX: number, cellY: number, lobes: number): number {
  const fx = cellX - Math.floor(cellX);
  const fy = cellY - Math.floor(cellY);
  // Centered fan coordinate; mirror x about the cell center.
  const dx = fx - 0.5;
  // Lobe angle fanning out from the base of the palmette.
  const fan = Math.atan2(fy, Math.abs(dx) + 1e-4);
  const r = Math.sqrt(dx * dx + fy * fy);
  return fan * lobes + r * 6.0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — frieze bands cycle through palette[0..7]
export const anthemionFriezeMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Anthemion Frieze March',
  description: 'Greek palmette frieze marching sideways — minimal GPU cost',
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
    loadFragSource: () => import('./anthemion-frieze-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const friezeScroll = getParam(options, paramDefs, 'friezeScroll');
      const lobes = getParam(options, paramDefs, 'lobes');
      const bandDensity = getParam(options, paramDefs, 'bandDensity');
      return {
        u_cells: 6 * granularity, // base 6 cells across, granularity folded
        u_friezeScroll: friezeScroll,
        u_lobes: lobes,
        u_bandDensity: bandDensity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 6 * granularity;
    const friezeScroll = getParam(options, paramDefs, 'friezeScroll');
    const lobes = getParam(options, paramDefs, 'lobes');
    const bandDensity = getParam(options, paramDefs, 'bandDensity');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = ((y / shortEdge) * cells * (bandDensity / 3.5)) % 1.0;
      for (let x = 0; x < width; x++) {
        const cellX = (x / shortEdge) * cells + friezeScroll;

        const metric = anthemionMetric(cellX, cellY, lobes);
        const band = metric / TWO_PI + Math.floor(cellX);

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
