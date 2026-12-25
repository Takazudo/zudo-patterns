/**
 * shout-burst-throb — jagged shout balloons throbbing/scaling (animated).
 *
 * Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / epic pgen#3226.
 *
 * A regular lattice of star-burst "scream" balloons, each drawn as an OPEN
 * outline (interior kept at the background color so photo + text read through).
 * Each cell's balloon is a polar star — alternating outer spike tips and inner
 * notches. The emotion is a THROB: every balloon scales its radius up and down
 * on a per-cell-phased sine, so the field pulses like a shout. The host-resolved
 * `throbPhase` param scrolls that pulse; the shader and generate() contain NO
 * time math.
 *
 * CPU/GPU parity: the field is seed-INDEPENDENT (no u_seed on either path), and
 * every intermediate is run through Math.fround so the float32 GPU path and this
 * CPU path agree at the hard ink/no-ink outline boundary. At throbPhase=0
 * (neutral) generate() matches the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'shout-burst-throb';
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
  // Number of big spikes around each burst balloon.
  {
    type: 'slider',
    key: 'spikes',
    label: 'Spike Count',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  // How far the spike tips jut out past the notches, fraction of base radius.
  {
    type: 'slider',
    key: 'spikeLength',
    label: 'Spike Length',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.5,
  },
  // Outline half-width in lattice units (interior kept open).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Outline Width',
    min: 0.01,
    max: 0.06,
    step: 0.005,
    defaultValue: 0.03,
  },
  // Throb depth — peak radius swell as a fraction of the base radius.
  {
    type: 'slider',
    key: 'throbDepth',
    label: 'Throb Depth',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Throb phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam({ label: 'Balloon Density' }),
];

/**
 * Sine LFO at rate=1 sweeps throbPhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees the LFO returns to its start value at the loop
 * boundary, so loopable:true holds — every balloon completes one full throb.
 */
const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared SDF math (CPU twin of shout-burst-throb.frag)
// ─────────────────────────────────────────────────────────────────────────────

const fr = Math.fround;

/**
 * Star-burst radius for a given polar angle. Alternating outer/inner radii give
 * the jagged "scream" silhouette. spikeLen folds the spike-tip overshoot.
 * Mirrors the GLSL starRadius() float-for-float.
 */
function starRadius(angle: number, spikes: number, spikeLen: number): number {
  // cos(spikes*angle) cycles -1..1 across each spike pair; remap to 0..1 then
  // into [1, 1+spikeLen]. fround each step to match float32 GPU rounding.
  const c = fr(Math.cos(fr(spikes * angle)));
  const t = fr(fr(0.5) + fr(fr(0.5) * c));
  return fr(fr(1.0) + fr(spikeLen * t));
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — palette[0] base, palette[1..7] burst outlines.
export const shoutBurstThrob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Shout Burst Throb',
  description:
    'A field of jagged star-burst scream balloons with open interiors that throb — swelling and shrinking in a pulsing wave like a chorus of shouts.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar math + one cos, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./shout-burst-throb.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const spikes = getParam(options, paramDefs, 'spikes');
      const spikeLength = getParam(options, paramDefs, 'spikeLength');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const throbDepth = getParam(options, paramDefs, 'throbDepth');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');

      return {
        u_cellScale: cellScale * granularity, // granularity folded here
        u_baseCellScale: cellScale, // pre-granularity, for center anchor
        u_spikes: spikes,
        u_spikeLength: spikeLength,
        u_lineWidth: lineWidth,
        u_throbDepth: throbDepth,
        u_throbPhase: throbPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const spikes = getParam(options, paramDefs, 'spikes');
    const spikeLength = getParam(options, paramDefs, 'spikeLength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const throbDepth = getParam(options, paramDefs, 'throbDepth');

    // Motion param: default 0 → static output (matches GPU u_modActive==0.0).
    const throbPhase = getParam(options, paramDefs, 'throbPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const baseRadius = fr(0.32); // balloon footprint in lattice units

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Lattice coordinate, granularity-anchored about the canvas center.
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseCellScale,
          granularity,
        );

        // Integer cell id + local cell coordinate centered in [-0.5, 0.5].
        const cellIdX = Math.floor(wx);
        const cellIdY = Math.floor(wy);
        const localX = fr(fr(wx - cellIdX) - fr(0.5));
        const localY = fr(fr(wy - cellIdY) - fr(0.5));

        // Per-cell random in [0,1) from the audited bit-exact hash (GLSL twin).
        const cellHash = hash21(cellIdX, cellIdY);

        // Per-cell throb phase offset so neighbouring balloons pulse out of
        // sync. cellHash*2π spreads the start phase across the cells.
        const cellPhase = fr(cellHash * TWO_PI);
        const throbArg = fr(throbPhase + cellPhase);
        const throb = fr(fr(0.5) + fr(fr(0.5) * fr(Math.sin(throbArg))));
        const radius = fr(baseRadius * fr(fr(1.0) + fr(throbDepth * throb)));

        // Polar coordinates of the pixel within the cell.
        const dist = fr(Math.sqrt(fr(fr(localX * localX) + fr(localY * localY))));
        const angle = Math.atan2(localY, localX);

        // Star-burst boundary radius at this angle, scaled by the throb radius.
        const sr = fr(radius * starRadius(angle, spikes, spikeLength));

        // Signed distance to the outline; ink the pixel when |d| < halfWidth.
        const d = fr(dist - sr);
        const halfWidth = fr(radius * lineWidth);
        const inked = Math.abs(d) < halfWidth;

        let r = br0;
        let g = bg0;
        let b = bb0;
        if (inked) {
          // Bright outline color per cell from its hash (palette[1..7]).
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
