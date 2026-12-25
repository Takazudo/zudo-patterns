/**
 * gradient-band-glide.ts — animated GLSL pattern: gliding gradient bands
 *
 * Stripes & Lines family, animated. Diagonal bands, each a smooth gradient
 * between two adjacent palette colours, glide across the canvas along their
 * normal. Motion comes from a host-resolved `glidePhase` that scrolls the band
 * coordinate; NO time math in the shader.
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

const PATTERN_NAME = 'gradient-band-glide';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Number of gradient bands across the canvas (before granularity).
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Band axis angle in turns (0 = vertical bands gliding horizontally).
  {
    type: 'slider',
    key: 'angle',
    label: 'Band Angle',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Band scroll offset (in bands). Host pre-resolves modulation; NO time math in
  // the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'glidePhase',
    label: 'Glide Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 glides glidePhase by exactly one band per 4s
 * loop. Integer rate + one-band depth → the gradient bands glide endlessly and
 * land back on the t=0 positions at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  glidePhase: {
    paramKey: 'glidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — each band is a gradient between adjacent palette colours
export const gradientBandGlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gradient Band Glide',
  description: 'Diagonal gradient bands gliding smoothly across the canvas along their normal',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one projected band coordinate + a mix() per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gradient-band-glide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const angle = getParam(options, paramDefs, 'angle');
      const glidePhase = getParam(options, paramDefs, 'glidePhase');

      return {
        u_bandCount: bandCount * granularity, // granularity folded into band count
        u_angle: angle,
        u_glidePhase: glidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount') * granularity;
    const angle = getParam(options, paramDefs, 'angle');
    const glidePhase = getParam(options, paramDefs, 'glidePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const theta = angle * TWO_PI;
    const ax = Math.cos(theta);
    const ay = Math.sin(theta);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height - 1);
      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);
        // Projected coordinate along the band normal, [0,1].
        const t = (u * ax + v * ay) * 0.5 + 0.5;
        const band = t * bandCount + glidePhase;
        const bucketRaw = Math.floor(band);
        const frac = band - bucketRaw; // 0..1 gradient within the band

        const i0 = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const i1 = (((bucketRaw + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [r0, g0, b0] = colors[i0];
        const [r1, g1, b1] = colors[i1];
        const r = Math.round(r0 + (r1 - r0) * frac);
        const g = Math.round(g0 + (g1 - g0) * frac);
        const b = Math.round(b0 + (b1 - b0) * frac);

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
