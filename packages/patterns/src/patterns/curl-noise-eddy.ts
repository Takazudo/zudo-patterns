/**
 * curl-noise-eddy.ts — divergence-free curl-noise eddy field (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * A value-noise scalar potential's curl gives a divergence-free 2D vector field.
 * The field's local rotation magnitude (the speed |curl|) is banded into palette
 * colors, drawing the swirling eddies of an incompressible flow. A modulatable
 * phase param (`eddyPhase`) is added to the potential sample coord so the whole
 * eddy field slides and the swirls churn. NO time math in the shader —
 * `eddyPhase` is host-resolved per frame.
 *
 * CPU↔GPU parity: the curl is computed from the SAME value-noise twin
 * (curlNoise2D mirrors curlNoise() in helpers2.glsl, both built on the parity-safe
 * hash21-lattice valueNoise) with identical eps central differences, and both
 * paths band |curl| with the same hard floor(). At eddyPhase=0 the CPU static
 * frame byte-matches the GPU u_modActive==0.0 branch.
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
import { curlNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'curl-noise-eddy';
const PALETTE_SIZE = 8;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Lateral drift added to the potential-field sample. Host resolves per frame
  // BEFORE buildUniforms/generate(); default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'eddyPhase',
    label: 'Eddy Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // How strongly |curl| is amplified before banding (eddy contrast).
  {
    type: 'slider',
    key: 'swirlGain',
    label: 'Swirl Gain',
    min: 1,
    max: 24,
    step: 0.5,
    defaultValue: 10,
  },
  // Palette band count over the [0,1] swirl-speed field.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // ── B-type granularity (folds into noise frequency) ──────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  eddyPhase: {
    paramKey: 'eddyPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4],
  },
};

// scheme-mode: indexed — curl-noise swirl speed bucketed across palette[0..7].
export const curlNoiseEddy: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Curl Noise Eddy',
  description:
    'Swirling eddies of an incompressible flow, the curl of a noise field banded into palette colors as the whole vortex field slowly churns.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': four value-noise lookups per pixel (curl central differences).
  perfScore: {
    reference: { isolated_p75_ms: 5.5, composite_4_p75_ms: 11.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./curl-noise-eddy.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const eddyPhase = getParam(options, paramDefs, 'eddyPhase');
      const swirlGain = getParam(options, paramDefs, 'swirlGain');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const baseFreq = 3.0;
      return {
        u_freq: f(baseFreq * granularity),
        u_eddyPhase: eddyPhase,
        u_swirlGain: swirlGain,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const eddyPhase = getParam(options, paramDefs, 'eddyPhase');
    const swirlGain = getParam(options, paramDefs, 'swirlGain');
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
        // Potential-field sample: scale by freq, add lateral drift to x.
        const sx = f(f(ux * freq) + eddyPhase);
        const sy = f(uy * freq);

        const [cx, cy] = curlNoise2D(sx, sy);
        // Swirl energy = |curl|^2 (no sqrt — keeps CPU/GPU bit-parity), amplified
        // then folded into [0,1) via fract.
        const energy = f(f(cx * cx) + f(cy * cy));
        const scaled = f(energy * swirlGain);
        const v = f(scaled - Math.floor(scaled));

        const bandF = Math.floor(f(v * bandCount));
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
