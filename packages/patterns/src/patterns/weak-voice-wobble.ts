/**
 * weak-voice-wobble — wavy weak-voice balloons wobbling (animated).
 *
 * Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / epic pgen#3226.
 *
 * A lattice of soft, wavy "weak voice" balloons, each an OPEN outline. The
 * perimeter is a gentle sinusoidal ripple (a circle with a low-amplitude wave),
 * and the wave undulates around the balloon — a trembling wobble that conveys a
 * faltering, timid voice. The host-resolved `wobblePhase` param scrolls the
 * ripple around the perimeter; the shader and generate() contain NO time math.
 *
 * CPU/GPU parity: seed-INDEPENDENT field, every intermediate run through
 * Math.fround, hard ink/no-ink outline boundary — no mix() in the static branch.
 * At wobblePhase=0 (neutral) generate() matches the GPU u_modActive==0.0 branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'weak-voice-wobble';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Balloon lattice density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Balloon Density',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // Number of gentle waves around the perimeter.
  {
    type: 'slider',
    key: 'waves',
    label: 'Wave Count',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  // Wave amplitude as a fraction of the base radius (gentle = small).
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amount',
    min: 0.02,
    max: 0.18,
    step: 0.005,
    defaultValue: 0.08,
  },
  // Outline half-width as a fraction of the radius (interior kept open).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Outline Width',
    min: 0.008,
    max: 0.05,
    step: 0.004,
    defaultValue: 0.022,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Wobble phase in radians. Host pre-resolves modulation here. NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'wobblePhase',
    label: 'Wobble Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam({ label: 'Balloon Density' }),
];

/**
 * Sine LFO at rate=2 sweeps wobblePhase over TWO full 2π cycles per 4s loop,
 * so the ripple drifts twice around the perimeter — a gentle, continuous
 * wobble. The integer rate keeps the loop seamless (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  wobblePhase: {
    paramKey: 'wobblePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
    depths: [TWO_PI],
  },
};

const fr = Math.fround;

/**
 * Wavy balloon radius for a polar angle — a circle plus a low-amplitude
 * sinusoidal ripple that the wobble phase scrolls around the perimeter.
 * Mirrors the GLSL wavyRadius() float-for-float.
 */
function wavyRadius(
  angle: number,
  waves: number,
  waveAmp: number,
  phase: number,
): number {
  const ripple = fr(Math.sin(fr(fr(waves * angle) + phase)));
  return fr(fr(1.0) + fr(waveAmp * ripple));
}

// scheme-mode: semantic — palette[0] base, palette[1..7] wavy outlines.
export const weakVoiceWobble: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Weak Voice Wobble',
  description:
    'A field of soft wavy weak-voice balloons with open interiors, their rippling outlines trembling in a gentle wobble like a faltering, timid voice.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar math + one sin, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./weak-voice-wobble.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const waves = getParam(options, paramDefs, 'waves');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const wobblePhase = getParam(options, paramDefs, 'wobblePhase');

      return {
        u_cellScale: cellScale * granularity, // granularity folded here
        u_baseCellScale: cellScale, // pre-granularity, for center anchor
        u_waves: waves,
        u_waveAmp: waveAmp,
        u_lineWidth: lineWidth,
        u_wobblePhase: wobblePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const waves = getParam(options, paramDefs, 'waves');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    // Motion param: default 0 → static output (matches GPU u_modActive==0.0).
    const wobblePhase = getParam(options, paramDefs, 'wobblePhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const baseRadius = fr(0.33);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseCellScale,
          granularity,
        );

        const cellIdX = Math.floor(wx);
        const cellIdY = Math.floor(wy);

        // Per-cell random in [0,1) — bit-exact hash21 twin.
        const cellHash = hash21(cellIdX, cellIdY);
        // Per-cell phase offset so neighbouring balloons wobble out of sync.
        const cellPhase = fr(cellHash * TWO_PI);

        const localX = fr(fr(wx - cellIdX) - fr(0.5));
        const localY = fr(fr(wy - cellIdY) - fr(0.5));

        const dist = fr(Math.sqrt(fr(fr(localX * localX) + fr(localY * localY))));
        const angle = Math.atan2(localY, localX);

        const phase = fr(wobblePhase + cellPhase);
        const sr = fr(baseRadius * wavyRadius(angle, waves, waveAmp, phase));

        const d = fr(dist - sr);
        const halfWidth = fr(baseRadius * lineWidth);
        const inked = Math.abs(d) < halfWidth;

        let r = br0;
        let g = bg0;
        let b = bb0;
        if (inked) {
          let brightIdx = Math.floor(fr(cellHash * 7)) + 1;
          if (brightIdx < 1) brightIdx = 1;
          if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
          [r, g, b] = colors[brightIdx];
        }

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
