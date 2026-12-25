/**
 * fbm-field-drift.ts — drifting fractal-Brownian-motion noise field (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * A multi-octave value-noise (fBm) height field is bucketed into palette bands.
 * The whole field drifts laterally with a modulatable phase param (`driftPhase`)
 * that is added to the sample coordinate, so the cloudscape slides sideways. The
 * shader contains NO time math — `driftPhase` is host-resolved per frame.
 *
 * CPU↔GPU parity: the CPU value-noise / fBm twin below mirrors the GLSL
 * value-noise (lib/hash.glsl hash21 + smoothstep lerp) bit-for-bit, and both the
 * CPU generate() and the .frag u_modActive==0.0 branch bucket the same fBm value
 * with the same hard floor(). At driftPhase=0 the two paths byte-match.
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
import { fbm2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'fbm-field-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Lateral drift offset added to the sample x-coordinate. Host resolves per
  // frame BEFORE buildUniforms/generate(); default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // fBm octave count. Bounded so per-pixel cost stays sane at large sizes.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  // Palette band count over the [0,1] fBm height field.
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

/**
 * Sine LFO at rate=1 sweeps driftPhase over one full field period per 4s loop.
 * Integer rate ⇒ the LFO returns to its start value at the loop boundary, so
 * loopable:true holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4], // four noise units of lateral drift per loop
  },
};

// scheme-mode: indexed — fBm height field bucketed across palette[0..7].
export const fbmFieldDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'FBM Field Drift',
  description:
    'Soft cloud-like layers of fractal noise that slide sideways, banded into palette colors as a drifting fbm height field.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': bounded-octave fBm value-noise per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./fbm-field-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const octaves = getParam(options, paramDefs, 'octaves');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      // Base noise frequency (cells across the short axis); granularity folded in.
      const baseFreq = 3.0;
      return {
        u_freq: Math.fround(baseFreq * granularity),
        u_driftPhase: driftPhase,
        u_octaves: octaves,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const octaves = getParam(options, paramDefs, 'octaves');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const freq = Math.fround(3.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = Math.fround(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround(x / minDim);
        // Sample coord: scale by freq, add lateral drift to x.
        const sx = Math.fround(Math.fround(ux * freq) + driftPhase);
        const sy = Math.fround(uy * freq);

        const h = fbm2D(sx, sy, octaves);

        // Hard floor() band bucketing — matches GPU static branch.
        const bandF = Math.floor(Math.fround(h * bandCount));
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
