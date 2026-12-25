/**
 * ridged-multifractal-pulse.ts — ridged multifractal noise with a pulsing
 * sample drift (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * Ridged multifractal: each octave folds value noise through `1 - |2n - 1|` and
 * squares it, producing sharp mountain-ridge creases; octaves sum at doubling
 * frequency / halving amplitude. A modulatable phase param (`pulsePhase`) is
 * added to the sample x-coord so the ridge network drifts and pulses. NO time
 * math in the shader — `pulsePhase` is host-resolved per frame.
 *
 * CPU↔GPU parity: the local ridgedFbm() below is a bit-mirror of the GLSL
 * ridgedFbm() in the companion .frag — same valueNoise twin (parity-safe
 * hash21-lattice), same `1 - abs(2n-1)` ridge fold, same octave loop and float
 * ordering. Both paths band the ridge height with the same hard floor(), so at
 * pulsePhase=0 the CPU static frame byte-matches the GPU u_modActive==0.0 branch.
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
import { valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'ridged-multifractal-pulse';
const PALETTE_SIZE = 8;
const f = Math.fround;

// Ridged multifractal fBm — bit-mirror of ridgedFbm() in the companion .frag.
// Each octave: ridge = 1 - |2*valueNoise - 1|, squared; geometric amplitude.
function ridgedFbm(x: number, y: number, octaves: number): number {
  let sum = 0.0;
  let amp = 0.5;
  let freq = 1.0;
  const oct = Math.max(1, Math.min(6, Math.floor(octaves)));
  for (let i = 0; i < oct; i++) {
    const n = valueNoise2D(f(x * freq), f(y * freq));
    const r = f(1.0 - Math.abs(f(f(2.0 * n) - 1.0)));
    sum = f(sum + f(amp * f(r * r)));
    freq = f(freq * 2.0);
    amp = f(amp * 0.5);
  }
  return sum;
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // Ridge octave count. Bounded so per-pixel cost stays sane at large sizes.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  // Palette band count over the ridge height field.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4],
  },
};

// scheme-mode: indexed — ridged multifractal height bucketed across palette[0..7].
export const ridgedMultifractalPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ridged Multifractal Pulse',
  description:
    'Sharp creased mountain ridges of ridged-multifractal noise, banded into palette colors as the ridge network drifts and pulses.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': bounded-octave ridged value-noise per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./ridged-multifractal-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const octaves = getParam(options, paramDefs, 'octaves');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const baseFreq = 3.0;
      return {
        u_freq: f(baseFreq * granularity),
        u_pulsePhase: pulsePhase,
        u_octaves: octaves,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const octaves = getParam(options, paramDefs, 'octaves');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const freq = f(3.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = f(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = f(x / minDim);
        const sx = f(f(ux * freq) + pulsePhase);
        const sy = f(uy * freq);

        const h = ridgedFbm(sx, sy, octaves);

        const bandF = Math.floor(f(h * bandCount));
        const bucket = ((bandF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
