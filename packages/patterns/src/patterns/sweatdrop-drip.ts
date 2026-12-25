/**
 * sweatdrop-drip — anime sweat drops dripping / pulsing (emanata accent motif).
 *
 * Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226).
 *
 * A lattice of cells, each hosting a single teardrop ("ase" sweat drop) glyph.
 * Each drop slides downward within its cell on its own phase (the classic
 * dripping beat), wrapping back to the top — and its size pulses slightly as it
 * falls. The drops frame the OPEN center rather than filling it, reading as
 * sweat emanata over a photo + text. The modulatable `dripPhase` param scrolls
 * every drop through one full fall per loop.
 *
 * Motion comes entirely from the host-resolved `dripPhase` param — the shader
 * and generate() contain NO time math. At dripPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * Seed-INDEPENDENT field (shader omits u_seed too) so the static output is
 * byte-matchable; hash21/hash22 mirror lib/hash.glsl exactly.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'sweatdrop-drip';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Drop lattice density — drops across the shorter screen axis.
  {
    type: 'slider',
    key: 'dropScale',
    label: 'Drop Density',
    min: 2,
    max: 10,
    step: 0.5,
    defaultValue: 5,
  },
  // Drop radius as a fraction of cell size.
  {
    type: 'slider',
    key: 'dropSize',
    label: 'Drop Size',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Drip phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). Default MUST be 0.
  {
    type: 'slider',
    key: 'dripPhase',
    label: 'Drip Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps dripPhase over one full 2π cycle per 4s loop. The
 * fall position is fract()-wrapped on (dripPhase/2π + hash), so an integer rate
 * makes each drop fall exactly once per loop and reset seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  dripPhase: {
    paramKey: 'dripPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Teardrop glyph (CPU twin of .frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Teardrop coverage at local offset (dx,dy) from the drop center for radius r.
 * Round bottom (a circle) with a tapered point on top: above center (dy<0) the
 * horizontal extent is divided by a taper that shrinks toward the tip, pinching
 * the drop into a point. `taper` is clamped to a small positive floor so the
 * division never hits zero (mirrors the GLSL max() guard). Returns [0,1].
 * All math through Math.fround for GPU highp parity.
 */
function teardropGlyph(dx: number, dy: number, r: number): number {
  const fr = Math.fround;
  // taper ∈ (0.05 .. 1]: 1 at/below center, shrinking above center toward tip.
  const taperRaw = fr(1.0 + fr(Math.min(dy, 0.0) * 2.2));
  const taper = fr(Math.max(taperRaw, 0.05));
  const widthScaled = fr(dx / taper);
  const d = fr(Math.sqrt(fr(fr(widthScaled * widthScaled) + fr(dy * dy))));
  const cov = fr(1.0 - fr(d / r));
  return cov > 0 ? cov : 0;
}

// scheme-mode: semantic — palette[0] is the base, palette[1..7] are drops.
export const sweatdropDrip: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sweatdrop Drip',
  description:
    'Anime sweat drops scattered around the canvas, each sliding downward and pulsing as it falls — sweat emanata framing an open center for photo and text.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': single lattice cell lookup + one sqrt, no fbm / voronoi loop.
  perfScore: {
    reference: { isolated_p75_ms: 1.8, composite_4_p75_ms: 3.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./sweatdrop-drip.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dropScale = getParam(options, paramDefs, 'dropScale');
      const dropSize = getParam(options, paramDefs, 'dropSize');
      const dripPhase = getParam(options, paramDefs, 'dripPhase');

      return {
        u_dropScale: dropScale * granularity, // granularity folded here
        u_baseDropScale: dropScale, // pre-granularity, for center anchor
        u_dropSize: dropSize,
        u_dripPhase: dripPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseDropScale = getParam(options, paramDefs, 'dropScale');
    const dropSize = getParam(options, paramDefs, 'dropSize');
    const dripPhase = getParam(options, paramDefs, 'dripPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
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
          baseDropScale,
          granularity,
        );

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        const fx = fr(wx - cellX);
        const fy = fr(wy - cellY);

        const [jx] = hash22(cellX, cellY);
        const cellHash = hash21(cellX, cellY);

        // Horizontal drop center jittered; vertical center DRIPS down on phase.
        const cx = fr(0.2 + fr(jx * 0.6));
        // fall ∈ [0,1): drop descends, wrapping at the bottom. Per-cell offset.
        const fallRaw = fr(fr(dripPhase / TWO_PI) + cellHash);
        const fall = fr(fallRaw - Math.floor(fallRaw)); // fract
        const cy = fr(0.15 + fr(fall * 0.7));

        // Size pulse as it falls (slight swell mid-fall).
        const pulse = fr(0.85 + 0.15 * fr(Math.sin(fr(fall * TWO_PI))));
        const rEff = fr(dropSize * pulse);

        const dx = fr(fx - cx);
        const dy = fr(fy - cy);
        const cov = teardropGlyph(dx, dy, rEff);

        let brightIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (brightIdx < 1) brightIdx = 1;
        if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
        const [brR, brG, brB] = colors[brightIdx];

        // Hard floor() step bucketing so the GPU static branch byte-matches.
        const steps = 4.0;
        const litLevel = fr(Math.floor(fr(cov * steps)) / steps);

        const r = Math.round(br0 + (brR - br0) * litLevel);
        const g = Math.round(bg0 + (brG - bg0) * litLevel);
        const b = Math.round(bb0 + (brB - bb0) * litLevel);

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
