/**
 * anger-spike-jitter — angry spike bubbles jittering (animated).
 *
 * Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / epic pgen#3226.
 *
 * A lattice of sharp-spiked "anger" bubbles, each an OPEN outline. Unlike the
 * smooth throb of shout-burst-throb, these JITTER: each balloon's center darts
 * around on a tight high-frequency Lissajous wobble (a per-cell-phased shake),
 * conveying agitation. The host-resolved `jitterPhase` param scrolls the wobble;
 * the shader and generate() contain NO time math.
 *
 * CPU/GPU parity: seed-INDEPENDENT field, every intermediate run through
 * Math.fround, hard ink/no-ink outline boundary — no mix() in the static branch.
 * At jitterPhase=0 (neutral) generate() matches the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'anger-spike-jitter';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Bubble lattice density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Bubble Density',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // Number of sharp spikes around each angry bubble.
  {
    type: 'slider',
    key: 'spikes',
    label: 'Spike Count',
    min: 8,
    max: 20,
    step: 1,
    defaultValue: 13,
  },
  // Spike sharpness — exponent on the spike profile (higher = needle-sharp).
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Spike Sharpness',
    min: 1,
    max: 5,
    step: 0.1,
    defaultValue: 2.4,
  },
  // Outline half-width as a fraction of the radius (interior kept open).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Outline Width',
    min: 0.01,
    max: 0.06,
    step: 0.005,
    defaultValue: 0.03,
  },
  // Jitter amplitude — peak center shake as a fraction of the cell.
  {
    type: 'slider',
    key: 'jitterAmp',
    label: 'Jitter Amount',
    min: 0,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Jitter phase in radians. Host pre-resolves modulation here. NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'jitterPhase',
    label: 'Jitter Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam({ label: 'Bubble Density' }),
];

/**
 * Sine LFO at rate=3 sweeps jitterPhase over THREE full 2π cycles per 4s loop.
 * The higher integer rate makes the shake fast and agitated while still
 * returning to its start value at the loop boundary (seamless, loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  jitterPhase: {
    paramKey: 'jitterPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 3, phase: 0 }],
    depths: [TWO_PI],
  },
};

const fr = Math.fround;

/**
 * Sharp-spike radius for a polar angle. abs(cos) raised to `sharpness` gives a
 * needle-tip profile (sharper than the smooth cosine of shout-burst-throb).
 * Mirrors the GLSL spikeRadius() float-for-float.
 */
function spikeRadius(angle: number, spikes: number, sharpness: number): number {
  const c = fr(Math.abs(fr(Math.cos(fr(fr(spikes * angle) * fr(0.5))))));
  const tip = fr(Math.pow(c, sharpness));
  return fr(fr(0.7) + fr(0.3 * tip));
}

// scheme-mode: semantic — palette[0] base, palette[1..7] spike outlines.
export const angerSpikeJitter: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Anger Spike Jitter',
  description:
    'A field of sharp-spiked anger bubbles with open interiors, each darting in a tight agitated jitter like trembling with rage.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar math + pow + two trig, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.6, composite_4_p75_ms: 3.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./anger-spike-jitter.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const spikes = getParam(options, paramDefs, 'spikes');
      const sharpness = getParam(options, paramDefs, 'sharpness');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const jitterAmp = getParam(options, paramDefs, 'jitterAmp');
      const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

      return {
        u_cellScale: cellScale * granularity, // granularity folded here
        u_baseCellScale: cellScale, // pre-granularity, for center anchor
        u_spikes: spikes,
        u_sharpness: sharpness,
        u_lineWidth: lineWidth,
        u_jitterAmp: jitterAmp,
        u_jitterPhase: jitterPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const spikes = getParam(options, paramDefs, 'spikes');
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const jitterAmp = getParam(options, paramDefs, 'jitterAmp');

    // Motion param: default 0 → static output (matches GPU u_modActive==0.0).
    const jitterPhase = getParam(options, paramDefs, 'jitterPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const baseRadius = fr(0.34);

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
        const cellPhase = fr(cellHash * TWO_PI);

        // Tight Lissajous jitter of the cell center. Integer harmonics (2,3)
        // on jitterPhase keep the loop seamless. fround to match the shader.
        const jx = fr(jitterAmp * fr(Math.sin(fr(fr(jitterPhase * 2) + cellPhase))));
        const jy = fr(jitterAmp * fr(Math.cos(fr(fr(jitterPhase * 3) + cellPhase))));

        // Local coordinate within the cell, shifted by the jitter offset.
        const localX = fr(fr(fr(wx - cellIdX) - fr(0.5)) - jx);
        const localY = fr(fr(fr(wy - cellIdY) - fr(0.5)) - jy);

        const dist = fr(Math.sqrt(fr(fr(localX * localX) + fr(localY * localY))));
        const angle = Math.atan2(localY, localX);

        const sr = fr(baseRadius * spikeRadius(angle, spikes, sharpness));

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
