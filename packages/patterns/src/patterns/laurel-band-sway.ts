/**
 * laurel-band-sway.ts — laurel-wreath leaf band swaying along its axis
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Lays out a horizontal laurel band — paired leaves angled off a central stem.
 * A per-leaf metric (distance to the nearest angled leaf rib) is quantized into
 * palette bands. A modulatable motion param (`sway`) shears the leaf angle as a
 * function of x so the whole band appears to sway. The shader contains NO time
 * math — `sway` is host-resolved per frame.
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

const PATTERN_NAME = 'laurel-band-sway';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Sway phase that shears the leaf angle. Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame value.
  // NO time math in the shader. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of leaf pairs across the band width.
  {
    type: 'slider',
    key: 'leaves',
    label: 'Leaf Pairs',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  // Resting tilt angle of the leaves off the stem (radians).
  {
    type: 'slider',
    key: 'tilt',
    label: 'Leaf Tilt',
    min: 0.1,
    max: 1.2,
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
 * Sine LFO at rate=1 sways `sway` smoothly back and forth across one full cycle
 * per 4s loop. A full sine cycle returns to its start value and slope, so the
 * leaves sway and settle seamlessly. Integer rate guarantees loop closure
 * (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  sway: {
    paramKey: 'sway',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared laurel math (must match laurel-band-sway.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Distance to the nearest angled laurel leaf rib in cell space. */
function leafMetric(
  cellX: number,
  ny: number,
  tilt: number,
  swayShear: number,
): number {
  const fx = cellX - Math.floor(cellX) - 0.5;
  // Leaf rib is a line at angle (tilt + swayShear) off the stem; mirror about y.
  const angle = tilt + swayShear;
  const side = ny < 0.5 ? -1 : 1;
  const dy = (ny - 0.5) * side;
  // Signed distance to the rib line through the cell center.
  return Math.abs(fx - dy * Math.tan(angle));
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — laurel leaf bands cycle through palette[0..7]
export const laurelBandSway: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Laurel Band Sway',
  description: 'Classical laurel-wreath leaf band swaying — minimal GPU cost',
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
    loadFragSource: () => import('./laurel-band-sway.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sway = getParam(options, paramDefs, 'sway');
      const leaves = getParam(options, paramDefs, 'leaves');
      const tilt = getParam(options, paramDefs, 'tilt');
      return {
        u_cells: 8 * granularity, // base 8 leaf cells across, granularity folded
        u_sway: sway,
        u_leaves: leaves,
        u_tilt: tilt,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 8 * granularity;
    const sway = getParam(options, paramDefs, 'sway');
    const leaves = getParam(options, paramDefs, 'leaves');
    const tilt = getParam(options, paramDefs, 'tilt');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const rowF = (y / shortEdge) * cells;
      const ny = rowF - Math.floor(rowF);
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const cellX = nx * leaves;
        // Sway shear varies along x so the band sways as a travelling wave.
        const swayShear = 0.4 * Math.sin(nx * TWO_PI + sway * TWO_PI);

        const m = leafMetric(cellX, ny, tilt, swayShear);
        const band = Math.floor(m * 18.0) + Math.floor(cellX);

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
