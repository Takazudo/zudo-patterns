/**
 * stripe-hue-cycle.ts — static stripes whose colors cycle through the palette (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Vertical stripes that stay geometrically fixed while their palette index is
 * offset by a host-resolved phase param (`huePhase`), so the colors rotate
 * through the bars without the bars moving. The shader contains NO time math —
 * `huePhase` is host-resolved per frame (default 0 ⇒ static output matching the
 * CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'stripe-hue-cycle';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Added to the palette index (NOT the geometric band) so colors cycle while
  // the bars stay fixed. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'huePhase',
    label: 'Hue Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Stripe band period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 120,
    step: 1,
    defaultValue: 26,
  },
  // Diagonal tilt of the bars. 0 = vertical stripes.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Tilt',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps huePhase across exactly one full palette cycle per 4s loop
 * (depth = PALETTE_SIZE), so the colors advance one full rotation and wrap
 * seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  huePhase: {
    paramKey: 'huePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — stripes cycle through palette[0..7]
export const stripeHueCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Stripe Hue Cycle',
  description: 'Fixed stripes whose colors rotate through the palette — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor() + an index add per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./stripe-hue-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const huePhase = getParam(options, paramDefs, 'huePhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const tilt = getParam(options, paramDefs, 'tilt');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_tilt: tilt,
        u_huePhase: huePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const tilt = getParam(options, paramDefs, 'tilt');
    const huePhase = getParam(options, paramDefs, 'huePhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Geometric band stays fixed; huePhase shifts the palette index only.
        const stripeIndex = Math.floor((x + y * tilt) / stripeScale);
        const bucketRaw = stripeIndex + Math.floor(huePhase);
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
