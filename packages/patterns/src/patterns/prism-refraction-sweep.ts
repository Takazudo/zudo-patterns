/**
 * prism-refraction-sweep.ts — diagonal prism spectrum (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Projects each pixel onto a tilted axis and bands the projection into palette
 * stripes, like a spectrum refracted through a prism. A host-resolved phase
 * (`sweepPhase`) slides the spectrum along the axis so the refraction sweeps
 * across the frame. The shader contains NO time math.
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

const PATTERN_NAME = 'prism-refraction-sweep';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Spectrum band density along the axis. Default 8 ≡ old constant. Granularity-folded.
  {
    type: 'slider',
    key: 'spectrumDensity',
    label: 'Spectrum Density',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Tilt of the refraction axis (radians). Default 0.6 ≡ old constant.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Axis Tilt',
    min: -1.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spectrum stripes cycle through palette[0..7]
export const prismRefractionSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Prism Refraction Sweep',
  description: 'A refracted spectrum that sweeps along a tilted prism axis — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a dot product + a few arith ops per pixel, no loops/trig/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./prism-refraction-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const spectrumDensity = getParam(options, paramDefs, 'spectrumDensity');
      const tilt = getParam(options, paramDefs, 'tilt');

      return {
        u_spectrumDensity: spectrumDensity * granularity, // density + granularity folded
        u_sweepPhase: sweepPhase,
        u_tilt: tilt,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spectrumDensity = getParam(options, paramDefs, 'spectrumDensity');
    const specK = spectrumDensity * granularity;
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const tilt = getParam(options, paramDefs, 'tilt');

    // Axis direction — computed once (matches the .frag's per-pixel cos/sin of a
    // uniform; identical value, so parity holds).
    const ax = Math.cos(tilt);
    const ay = Math.sin(tilt);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        // Project onto the tilted axis, band along it, sweep with the phase.
        const proj = px * ax + py * ay;
        const band = proj * specK + sweepPhase;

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
