/**
 * barberpole-helix-spin.ts — barber-pole helical stripes (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Steep diagonal stripes whose band coordinate is offset by a host-resolved
 * phase param (`spinPhase`). Because the stripes are steep, advancing the band
 * coordinate reads as the classic barber-pole upward (or downward) helix spin.
 * The shader contains NO time math — `spinPhase` is host-resolved per frame
 * (default 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'barberpole-helix-spin';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Stripe period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 8,
    max: 120,
    step: 1,
    defaultValue: 36,
  },
  // Helix steepness — how much the band slants per pixel of height.
  {
    type: 'slider',
    key: 'helix',
    label: 'Helix Steepness',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps spinPhase across one full palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands) → seamless continuous helix spin.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — helical stripes cycle through palette[0..7]
export const barberpoleHelixSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Barber-Pole Helix Spin',
  description: 'Helical barber-pole stripes spinning along the pole — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of mul/add + one floor() per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./barberpole-helix-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const helix = getParam(options, paramDefs, 'helix');

      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_helix: helix,
        u_spinPhase: spinPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const helix = getParam(options, paramDefs, 'helix');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Steep diagonal band — x drives the pole, y*helix slants the helix.
        const band = (x + y * helix) / stripeScale + spinPhase;
        const bucketRaw = Math.floor(band);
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
