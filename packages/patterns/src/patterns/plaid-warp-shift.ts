/**
 * plaid-warp-shift.ts — plaid grid whose warp (vertical) bands slide (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * Overlapping warp (vertical) and weft (horizontal) colour bands form a plaid.
 * The warp bands scroll horizontally with a host-resolved phase param
 * (`shiftPhase`, default 0). Cell colour is a hard floor() bucket of the
 * combined band index — no time math in the shader; motion is host-resolved.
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

const PATTERN_NAME = 'plaid-warp-shift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved per frame (resolveModulatedParams runs before
  // buildUniforms/generate). Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders — seedRandomize:false (0 PRNG draws), not modulatable.
  {
    type: 'slider',
    key: 'bands',
    label: 'Band Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full palette cycle of warp bands per loop
  },
};

// scheme-mode: indexed — plaid cells cycle through palette[0..7]
export const plaidWarpShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plaid Warp Shift',
  description: 'Plaid grid whose vertical warp bands slide sideways — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/mod ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./plaid-warp-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
      const bands = getParam(options, paramDefs, 'bands');
      // Uniform order matches 'uniform float …' in plaid-warp-shift.frag.
      return {
        u_bandScale: bands * granularity,
        u_shiftPhase: shiftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bands = getParam(options, paramDefs, 'bands');
    const bandScale = bands * granularity;
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      const weftBand = Math.floor(py * bandScale);
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const warpBand = Math.floor(px * bandScale + shiftPhase);

        // Combine warp + weft band into a single bucket; warp weighted to make
        // the crossing colours read as overlapping threads.
        const bucketRaw = warpBand + weftBand * 3;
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
