/**
 * glow-pulse-bloom.ts — pulsing central glow bloom (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Computes a soft radial glow intensity that falls off from the canvas center,
 * scales it by a host-resolved phase (`pulsePhase`) so the bloom swells and
 * fades, then maps the intensity onto a palette gradient. Default 0 ⇒ static
 * (full-strength glow). The shader contains NO time math.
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

const PATTERN_NAME = 'glow-pulse-bloom';
const PALETTE_SIZE = 8;
const TWO_PI = Math.fround(Math.PI * 2);

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Glow radius (how far the bloom reaches).
  {
    type: 'slider',
    key: 'glowRadius',
    label: 'Glow Radius',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Glow falloff sharpness.
  {
    type: 'slider',
    key: 'falloff',
    label: 'Falloff',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — glow intensity maps onto palette[0..7]
export const glowPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Glow Pulse Bloom',
  description: 'A soft central glow that swells and fades — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + a sin() + a couple of arith ops per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./glow-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const glowRadius = getParam(options, paramDefs, 'glowRadius');
      const falloff = getParam(options, paramDefs, 'falloff');
      return {
        u_pulsePhase: pulsePhase,
        u_glowRadius: glowRadius,
        u_falloff: falloff,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const glowRadius = getParam(options, paramDefs, 'glowRadius');
    const falloff = getParam(options, paramDefs, 'falloff');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    // Pulse swell: cos wave in [0,1] keeps default (phase 0) at full strength.
    const swell = Math.fround(
      Math.fround(0.65) +
        Math.fround(Math.fround(0.35) * Math.cos(Math.fround(pulsePhase * TWO_PI))),
    );
    // Granularity folds into the effective radius (higher = larger bloom).
    const radius = Math.fround(Math.fround(glowRadius * granularity) * swell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width * 0.5)) / shortEdge);

        const r = Math.fround(Math.sqrt(Math.fround(px * px) + Math.fround(py * py)));
        // Glow intensity in [0,1]: 1 at center, fading by radius/falloff.
        const norm = Math.fround(r / radius);
        const glow = Math.fround(
          Math.fround(1.0) / Math.fround(1.0 + Math.fround(Math.fround(norm * norm) * falloff)),
        );

        const stop = Math.fround(glow * Math.fround(PALETTE_SIZE - 1));
        const i0 = Math.min(Math.floor(stop), PALETTE_SIZE - 1);
        const i1 = Math.min(i0 + 1, PALETTE_SIZE - 1);
        const frac = Math.fround(stop - Math.floor(stop));

        const [r0, g0, b0] = colors[i0];
        const [r1, g1, b1] = colors[i1];

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(r0 + Math.fround(Math.fround(r1 - r0) * frac));
        data[idx + 1] = Math.fround(g0 + Math.fround(Math.fround(g1 - g0) * frac));
        data[idx + 2] = Math.fround(b0 + Math.fround(Math.fround(b1 - b0) * frac));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
