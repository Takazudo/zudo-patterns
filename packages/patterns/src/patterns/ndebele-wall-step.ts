/**
 * ndebele-wall-step.ts — stepped Ndebele wall gables that march (animated GLSL).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models Ndebele house-front murals: bold black-outlined geometric blocks built
 * from stepped (staircase) edges. Each cell's palette band is chosen from a
 * stepped coordinate — the column index is offset by a staircase of the row, so
 * vertical seams zig-zag like the painted gable steps. The host-resolved
 * `stepScroll` param marches the staircase sideways. The shader contains NO time
 * math — `stepScroll` is host-resolved per frame BEFORE buildUniforms.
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

const PATTERN_NAME = 'ndebele-wall-step';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal staircase offset added to the column coordinate. Host resolves
  // modulation into this value before buildUniforms / generate(). NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'stepScroll',
    label: 'Step March',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of stepped gable blocks across the shorter axis.
  {
    type: 'slider',
    key: 'blocks',
    label: 'Gable Blocks',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 7,
  },
  // Staircase rise — how many columns the seam shifts per row of blocks.
  {
    type: 'slider',
    key: 'stairRise',
    label: 'Stair Rise',
    min: 0,
    max: 4,
    step: 0.05,
    defaultValue: 1,
  },
  // Black-outline darkening between adjacent gable blocks.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 marches the staircase exactly one block per 4s loop.
 * Depth = 1 = one block, so the gables return to start at the loop boundary
 * (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  stepScroll: {
    paramKey: 'stepScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — gable blocks cycle through palette[0..7]
export const ndebeleWallStep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ndebele Wall Step',
  description: 'Stepped Ndebele gable blocks with a staircase that marches sideways',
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
    loadFragSource: () => import('./ndebele-wall-step.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const stepScroll = getParam(options, paramDefs, 'stepScroll');
      const blocks = getParam(options, paramDefs, 'blocks');
      const stairRise = getParam(options, paramDefs, 'stairRise');
      const outline = getParam(options, paramDefs, 'outline');

      return {
        u_blocks: blocks * granularity, // granularity folded here
        u_stepScroll: stepScroll,
        u_stairRise: stairRise,
        u_outline: outline,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blocks = getParam(options, paramDefs, 'blocks') * granularity;
    const stepScroll = getParam(options, paramDefs, 'stepScroll');
    const stairRise = getParam(options, paramDefs, 'stairRise');
    const outline = getParam(options, paramDefs, 'outline');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge + 0.5;
      const row = Math.floor(uy * blocks);
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge + 0.5;

        // Staircase: each row shifts the column seam by stairRise blocks,
        // marched horizontally by stepScroll.
        const col = Math.floor(ux * blocks + row * stairRise + stepScroll);

        const bandRaw = col + row;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Black outline: darken the cells along the stepped seam (odd parity).
        const parity = (((col + row) % 2) + 2) % 2;
        const shade = parity === 0 ? 1 : 1 - outline;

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
