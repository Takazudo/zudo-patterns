/**
 * accordion-pleat-breathe.ts — animated GLSL pattern: accordion pleat spacing
 *
 * Stripes & Lines family, animated. Vertical pleat bands whose spacing
 * compresses and expands accordion-style: a sinusoidal warp applied to the
 * horizontal coordinate bunches bands together on one side and spreads them on
 * the other, and the warp travels across. Motion comes from a host-resolved
 * `pleatPhase`; NO time math in the shader.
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

const PATTERN_NAME = 'accordion-pleat-breathe';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Number of pleat bands across the canvas width (before granularity).
  {
    type: 'slider',
    key: 'pleatCount',
    label: 'Pleat Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  // Warp strength: how strongly the spacing bunches/spreads (0 = even spacing).
  {
    type: 'slider',
    key: 'warpStrength',
    label: 'Warp Strength',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.25,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Warp phase (in turns) sweeping the compression front across. Host
  // pre-resolves modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'pleatPhase',
    label: 'Pleat Phase',
    min: -1,
    max: 1,
    step: 0.005,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=1 sweeps pleatPhase through one full turn per 4s
 * loop, so the accordion compresses and expands once and returns to its t=0
 * spacing at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pleatPhase: {
    paramKey: 'pleatPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — pleat bands cycle through palette[0..7]
export const accordionPleatBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Accordion Pleat Breathe',
  description: 'Vertical pleat bands whose spacing compresses and expands like a breathing accordion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one sin() warp + a floor() bucket per pixel, no loops or noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./accordion-pleat-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pleatCount = getParam(options, paramDefs, 'pleatCount');
      const warpStrength = getParam(options, paramDefs, 'warpStrength');
      const pleatPhase = getParam(options, paramDefs, 'pleatPhase');

      return {
        u_pleatCount: pleatCount * granularity, // granularity folded into pleat density
        u_warpStrength: warpStrength,
        u_pleatPhase: pleatPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pleatCount = getParam(options, paramDefs, 'pleatCount') * granularity;
    const warpStrength = getParam(options, paramDefs, 'warpStrength');
    const pleatPhase = getParam(options, paramDefs, 'pleatPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Bands are vertical → colour depends only on x; compute one row, fill columns.
    for (let x = 0; x < width; x++) {
      const u = x / Math.max(1, width - 1);
      // Accordion warp: add a sine bump to u so spacing bunches/spreads. The
      // phase term sweeps the compression front across the canvas.
      const warp = warpStrength * Math.sin((u + pleatPhase) * TWO_PI);
      const warped = u + warp;
      const band = warped * pleatCount;
      const bucketRaw = Math.floor(band);
      const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      const [r, g, b] = colors[bucket];

      for (let y = 0; y < height; y++) {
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
