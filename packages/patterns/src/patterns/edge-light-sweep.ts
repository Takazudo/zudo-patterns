/**
 * edge-light-sweep.ts — animated GLSL pattern: a sweeping light leak
 *
 * Foundations family, animated. A soft, warm light-leak band (as if light spilled
 * across the lens) sweeps diagonally over a tinted base gradient, with a couple
 * of overlapping leak lobes for an organic film-leak feel. Motion comes from a
 * host-resolved `sweepPhase` that slides the leak across; NO time math in the
 * shader.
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

const PATTERN_NAME = 'edge-light-sweep';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Sweep direction angle in turns (0 = left→right).
  {
    type: 'slider',
    key: 'angle',
    label: 'Sweep Angle',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.12,
  },
  // Width of the light-leak band (in projected coordinate, smaller = tighter).
  {
    type: 'slider',
    key: 'leakWidth',
    label: 'Leak Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Intensity of the leak over the base gradient.
  {
    type: 'slider',
    key: 'leakIntensity',
    label: 'Leak Intensity',
    min: 0.2,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.9,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Sweep position along the leak axis. Host pre-resolves modulation; NO time
  // math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=2 sweeps sweepPhase across the full leak axis
 * (the leak travels off one edge and re-enters the other) once per 4s loop.
 * Integer rate + a full-traverse depth → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2],
  },
};

// scheme-mode: semantic — base gradient bg→fg + a warm fg light-leak band
export const edgeLightSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Edge Light Sweep',
  description: 'A soft warm light-leak band sweeping diagonally over a tinted gradient',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a base gradient + two exp() leak lobes per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./edge-light-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const angle = getParam(options, paramDefs, 'angle');
      const leakWidth = getParam(options, paramDefs, 'leakWidth');
      const leakIntensity = getParam(options, paramDefs, 'leakIntensity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');

      return {
        u_angle: angle,
        u_leakWidth: leakWidth / granularity, // granularity folded into leak width
        u_leakIntensity: leakIntensity,
        u_sweepPhase: sweepPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const angle = getParam(options, paramDefs, 'angle');
    const leakWidth = getParam(options, paramDefs, 'leakWidth') / granularity;
    const leakIntensity = getParam(options, paramDefs, 'leakIntensity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    // Base gradient end colour + two warm leak colours.
    const [g1R, g1G, g1B] = colors[2];
    const [leakAR, leakAG, leakAB] = colors[4];
    const [leakBR, leakBG, leakBB] = colors[5];

    const theta = angle * Math.PI * 2;
    const ax = Math.cos(theta);
    const ay = Math.sin(theta);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const invW2 = 1 / (leakWidth * leakWidth);

    for (let y = 0; y < height; y++) {
      const ny = y / Math.max(1, height - 1);
      for (let x = 0; x < width; x++) {
        const nx = x / Math.max(1, width - 1);

        // Projected coordinate along the leak axis, in [0,1].
        const t = (nx * ax + ny * ay) * 0.5 + 0.5;

        // Base gradient bg→g1 along the same axis.
        let r = bgR + (g1R - bgR) * t;
        let g = bgG + (g1G - bgG) * t;
        let b = bgB + (g1B - bgB) * t;

        // Two leak lobes sliding with sweepPhase (wrap into [0,1)).
        const c1 = ((0.4 + sweepPhase) % 1 + 1) % 1;
        const c2 = ((0.7 + sweepPhase * 0.8) % 1 + 1) % 1;
        const d1 = t - c1;
        const d2 = t - c2;
        const leak1 = Math.exp(-d1 * d1 * invW2) * leakIntensity;
        const leak2 = Math.exp(-d2 * d2 * invW2) * leakIntensity * 0.7;

        r = Math.min(255, r + leakAR * leak1 + leakBR * leak2);
        g = Math.min(255, g + leakAG * leak1 + leakBG * leak2);
        b = Math.min(255, b + leakAB * leak1 + leakBB * leak2);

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
