/**
 * meander-cascade.ts — Greek meander (key fret) lattice cascading vertically
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Maps each pixel to a meander cell coordinate. A folded fret metric (the
 * classic right-angled key-fret path, approximated with a triangle-wave fold of
 * the cell coordinates) selects a palette band. The whole lattice is translated
 * along y by a modulatable motion param (`cascade`), so the band of fret keys
 * appears to cascade downward. The shader contains NO time math — `cascade` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'meander-cascade';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Vertical cascade offset (in meander cells). Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame value.
  // NO time math in the shader. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'cascade',
    label: 'Cascade',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Right-angle fret turn count — fold depth of the key-fret path.
  {
    type: 'slider',
    key: 'frets',
    label: 'Fret Turns',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  // Thickness of the fret band relative to a cell (line vs filled-key look).
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `cascade` across exactly one meander cell per 4s
 * loop. Because the lattice repeats with unit cell period, the sawtooth wraps at
 * the cell boundary → seamless downward cascade. Integer rate guarantees the LFO
 * returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  cascade: {
    paramKey: 'cascade',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared meander math (must match meander-cascade.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Triangle-wave fold in [0,1]. */
function tri(v: number): number {
  const f = v - Math.floor(v);
  return f < 0.5 ? f * 2.0 : (1.0 - f) * 2.0;
}

/** Key-fret metric: folded right-angle path through the cell. */
function fretMetric(cellX: number, cellY: number, frets: number): number {
  const tx = tri(cellX * frets);
  const ty = tri(cellY * frets);
  // L-shaped key: max of the two folds traces the right-angle fret corners.
  return Math.max(tx, ty);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — fret bands cycle through palette[0..7]
export const meanderCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Meander Cascade',
  description: 'Greek key-fret lattice cascading downward — minimal GPU cost',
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
    loadFragSource: () => import('./meander-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cascade = getParam(options, paramDefs, 'cascade');
      const frets = getParam(options, paramDefs, 'frets');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');
      return {
        u_cells: 5 * granularity, // base 5 cells across, granularity folded
        u_cascade: cascade,
        u_frets: frets,
        u_bandWidth: bandWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = 5 * granularity;
    const cascade = getParam(options, paramDefs, 'cascade');
    const frets = getParam(options, paramDefs, 'frets');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = (y / shortEdge) * cells + cascade;
      for (let x = 0; x < width; x++) {
        const cellX = (x / shortEdge) * cells;

        const m = fretMetric(cellX, cellY, frets);
        // Quantize the fret metric into bands, offset by the cell row so the
        // cascade reads as moving keys (matches the .frag).
        const band = Math.floor(m / Math.max(bandWidth, 1e-4)) + Math.floor(cellY);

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
