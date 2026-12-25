/**
 * gradient-drift-sweep.ts — drifting linear gradient wash (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Projects each pixel onto a tilted axis, scrolls that projection with a
 * host-resolved phase (`driftPhase`), and reads a smooth multi-stop gradient
 * across the foreground palette. The whole field slides diagonally as the phase
 * ramps, reading as a slow gradient drift. The shader contains NO time math —
 * `driftPhase` is host-resolved per frame; default 0 ⇒ static.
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

const PATTERN_NAME = 'gradient-drift-sweep';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host pre-resolves via resolveModulatedParams before
  // buildUniforms/generate. Default 0 = neutral/static. NO time math in shader.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Tilt angle of the gradient axis, in turns (0..1 = full circle).
  {
    type: 'slider',
    key: 'tiltTurns',
    label: 'Tilt',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.125,
  },
  // Number of palette bands packed across one drift period.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // B-type granularity — folds into the projection scale. Default 1 = identity.
  granularityParam(),
];

/**
 * Sawtooth LFO ramps driftPhase across exactly one band period per 4s loop,
 * producing a continuous diagonal gradient drift that wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — gradient stops cycle through palette[0..7]
export const gradientDriftSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gradient Drift Sweep',
  description: 'A tilted multi-stop gradient that drifts diagonally — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one dot product + a couple of trig/arith ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gradient-drift-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const tiltTurns = getParam(options, paramDefs, 'tiltTurns');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      return {
        u_driftPhase: driftPhase,
        u_tiltTurns: tiltTurns,
        u_bandCount: bandCount,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const tiltTurns = getParam(options, paramDefs, 'tiltTurns');
    const bandCount = getParam(options, paramDefs, 'bandCount');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const ang = Math.fround(tiltTurns * Math.fround(Math.PI * 2));
    const ca = Math.fround(Math.cos(ang));
    const sa = Math.fround(Math.sin(ang));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width * 0.5)) / shortEdge);

        // Project onto tilted axis, fold granularity into the projection scale.
        const proj = Math.fround(
          Math.fround(Math.fround(px * ca) + Math.fround(py * sa)) * granularity,
        );
        // Scrolling band coordinate.
        const t = Math.fround(Math.fround(proj * bandCount) + driftPhase);
        const f = Math.fround(t - Math.floor(t));

        const stop = Math.fround(f * PALETTE_SIZE);
        const i0 = Math.floor(stop) % PALETTE_SIZE;
        const i1 = (i0 + 1) % PALETTE_SIZE;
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
