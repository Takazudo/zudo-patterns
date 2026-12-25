/**
 * pinstripe-shimmer-glint.ts — animated GLSL pattern: shimmer sweep over stripes
 *
 * Stripes & Lines family, animated. A field of vertical palette stripes with a
 * bright diagonal shimmer highlight that sweeps across them, like light glinting
 * off brushed metal. Motion comes from a host-resolved `glintPhase` that slides
 * the highlight band; NO time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'pinstripe-shimmer-glint';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Number of vertical stripes across the canvas width (before granularity).
  {
    type: 'slider',
    key: 'stripeCount',
    label: 'Stripe Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  // Shimmer highlight band width (in projected coordinate).
  {
    type: 'slider',
    key: 'glintWidth',
    label: 'Glint Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Shimmer brightness boost added over the base stripe colour.
  {
    type: 'slider',
    key: 'glintIntensity',
    label: 'Glint Intensity',
    min: 0.2,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.85,
  },
  // Diagonal tilt of the shimmer band (horizontal shift per unit height).
  {
    type: 'slider',
    key: 'glintTilt',
    label: 'Glint Tilt',
    min: -1,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Shimmer band position. Host pre-resolves modulation; NO time math in the
  // shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'glintPhase',
    label: 'Glint Phase',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=2 sweeps glintPhase fully across the projected
 * axis once per 4s loop (the glint travels off one edge and re-enters the other).
 * Integer rate + full-traverse depth → seamless loop (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  glintPhase: {
    paramKey: 'glintPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2],
  },
};

// scheme-mode: indexed — vertical stripes cycle palette[0..7], glint brightens them
export const pinstripeShimmerGlint: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pinstripe Shimmer Glint',
  description: 'Vertical stripes with a bright diagonal shimmer sweeping across like light off brushed metal',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one stripe bucket + an exp() glint lobe per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pinstripe-shimmer-glint.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const stripeCount = getParam(options, paramDefs, 'stripeCount');
      const glintWidth = getParam(options, paramDefs, 'glintWidth');
      const glintIntensity = getParam(options, paramDefs, 'glintIntensity');
      const glintTilt = getParam(options, paramDefs, 'glintTilt');
      const glintPhase = getParam(options, paramDefs, 'glintPhase');

      return {
        u_stripeCount: stripeCount * granularity, // granularity folded into stripe density
        u_glintWidth: glintWidth,
        u_glintIntensity: glintIntensity,
        u_glintTilt: glintTilt,
        u_glintPhase: glintPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeCount = getParam(options, paramDefs, 'stripeCount') * granularity;
    const glintWidth = getParam(options, paramDefs, 'glintWidth');
    const glintIntensity = getParam(options, paramDefs, 'glintIntensity');
    const glintTilt = getParam(options, paramDefs, 'glintTilt');
    const glintPhase = getParam(options, paramDefs, 'glintPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const invW2 = 1 / (glintWidth * glintWidth);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height - 1);
      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);

        // Base stripe bucket.
        const stripeCoord = u * stripeCount;
        const bucketRaw = Math.floor(stripeCoord);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [br, bg, bb] = colors[bucket];

        // Diagonal shimmer band centre slides with glintPhase (wrap [0,1)).
        const axis = u + v * glintTilt;
        const center = (((0.5 + glintPhase) % 1) + 1) % 1;
        const d = axis - center;
        const glint = Math.exp(-d * d * invW2) * glintIntensity;

        // Brighten toward white in the glint band.
        const r = Math.min(255, br + (255 - br) * glint);
        const g = Math.min(255, bg + (255 - bg) * glint);
        const b = Math.min(255, bb + (255 - bb) * glint);

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
