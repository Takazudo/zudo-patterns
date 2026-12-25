/**
 * prism-tint-glow.ts — animated GLSL pattern: a breathing prismatic tint glow
 *
 * Foundations family, animated. A soft central glow whose tint breathes between
 * two palette colours while its radius gently expands and contracts, over a
 * dark base — like a slowly pulsing prismatic light behind frosted glass.
 * Distinct from breathing-vignette (edge-darkening): this breathes a coloured
 * glow OUTWARD from the centre and shifts hue as it pulses. Motion comes from a
 * host-resolved `breathePhase`; NO time math in the shader.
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

const PATTERN_NAME = 'prism-tint-glow';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Base glow radius as a fraction of the half-diagonal.
  {
    type: 'slider',
    key: 'glowRadius',
    label: 'Glow Radius',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  // How much the glow radius breathes (amplitude).
  {
    type: 'slider',
    key: 'breathAmount',
    label: 'Breath Amount',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
  },
  // Edge softness of the glow (falloff exponent).
  {
    type: 'slider',
    key: 'softness',
    label: 'Glow Softness',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.6,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Breathe phase in radians. Host pre-resolves modulation; NO time math in the
  // shader. Default MUST be 0 (neutral = static output, glow at base radius/tint).
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps breathePhase through one full cycle per 4s
 * loop, so both the radius wobble (cos) and the tint shift (sin) return to their
 * start at the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — dark bg + central glow tinted between two fg colours
export const prismTintGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Prism Tint Glow',
  description: 'A soft central glow breathing outward while its tint shifts between two palette colours',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one length() glow + a tint mix per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./prism-tint-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const glowRadius = getParam(options, paramDefs, 'glowRadius');
      const breathAmount = getParam(options, paramDefs, 'breathAmount');
      const softness = getParam(options, paramDefs, 'softness');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');

      return {
        u_glowRadius: glowRadius / granularity, // granularity folded into radius
        u_breathAmount: breathAmount,
        u_softness: softness,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const glowRadius = getParam(options, paramDefs, 'glowRadius') / granularity;
    const breathAmount = getParam(options, paramDefs, 'breathAmount');
    const softness = getParam(options, paramDefs, 'softness');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    // Two tint colours the glow shifts between.
    const [tAR, tAG, tAB] = colors[4];
    const [tBR, tBG, tBB] = colors[6];

    // Radius breathes (cos) and tint shifts (sin), both seamless over the loop.
    const radius = glowRadius * (1 + Math.cos(breathePhase) * breathAmount);
    const tintMix = 0.5 + 0.5 * Math.sin(breathePhase);

    const tintR = tAR + (tBR - tAR) * tintMix;
    const tintG = tAG + (tBG - tAG) * tintMix;
    const tintB = tAB + (tBB - tAB) * tintMix;

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.hypot(cx, cy);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = (y - cy) / halfDiag;
      for (let x = 0; x < width; x++) {
        const dx = (x - cx) / halfDiag;
        const r = Math.sqrt(dx * dx + dy * dy);

        // Soft glow: 1 at centre, fading to 0 by `radius`.
        const fall = Math.max(0, 1 - r / radius);
        const glow = Math.pow(fall, softness);

        const idx = (y * width + x) * 4;
        data[idx] = Math.round(bgR + (tintR - bgR) * glow);
        data[idx + 1] = Math.round(bgG + (tintG - bgG) * glow);
        data[idx + 2] = Math.round(bgB + (tintB - bgB) * glow);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
