/**
 * kuba-raffia-march.ts — Kuba raffia interlace weave that marches (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models Kuba (Bushoong) cut-pile raffia cloth: a diagonal interlace of warp
 * and weft fibers. The band coordinate is a diagonal (col + row of a square
 * lattice); a checker of (col, row) keys the over/under pile shade. The
 * host-resolved `weaveMarch` param marches the diagonal interlace. The shader
 * contains NO time math — `weaveMarch` is host-resolved per frame.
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

const PATTERN_NAME = 'kuba-raffia-march';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal interlace offset added to the lattice coordinate. Host-resolved
  // before buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'weaveMarch',
    label: 'Weave March',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of raffia lattice cells across the shorter axis.
  {
    type: 'slider',
    key: 'cells',
    label: 'Raffia Cells',
    min: 2,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  // Skew of the diagonal interlace — how steeply the weave shears.
  {
    type: 'slider',
    key: 'skew',
    label: 'Weave Skew',
    min: -2,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Cut-pile contrast — over/under shade strength.
  {
    type: 'slider',
    key: 'pile',
    label: 'Pile Contrast',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.3,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 marches the interlace exactly one cell per 4s loop.
 * Depth = 1 = one lattice cell, so the weave returns to its start at the loop
 * boundary (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  weaveMarch: {
    paramKey: 'weaveMarch',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — raffia diagonals cycle through palette[0..7]
export const kubaRaffiaMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kuba Raffia March',
  description: 'Kuba cut-pile raffia interlace marching along the diagonal weave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/mod() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kuba-raffia-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weaveMarch = getParam(options, paramDefs, 'weaveMarch');
      const cells = getParam(options, paramDefs, 'cells');
      const skew = getParam(options, paramDefs, 'skew');
      const pile = getParam(options, paramDefs, 'pile');

      return {
        u_cells: cells * granularity, // granularity folded here
        u_weaveMarch: weaveMarch,
        u_skew: skew,
        u_pile: pile,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'cells') * granularity;
    const weaveMarch = getParam(options, paramDefs, 'weaveMarch');
    const skew = getParam(options, paramDefs, 'skew');
    const pile = getParam(options, paramDefs, 'pile');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge + 0.5;
      const row = Math.floor(uy * cells);
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge + 0.5;
        const col = Math.floor(ux * cells);

        // Diagonal interlace coordinate, sheared by skew, marched by weaveMarch.
        const bandRaw = Math.floor(col + row * skew + weaveMarch);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Cut-pile over/under checker: even cells stand proud, odd recede.
        const overUnder = (((col + row) % 2) + 2) % 2;
        const shade = overUnder === 0 ? 1 + pile * 0.3 : 1 - pile;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * shade);
        data[idx + 1] = Math.min(255, cg * shade);
        data[idx + 2] = Math.min(255, cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
