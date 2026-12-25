/**
 * flash-ring-pulse — flash / explosion rings pulsing outward (emanata burst).
 *
 * Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226).
 *
 * A lattice of small ring emitters, each firing a thin concentric ring that
 * expands outward from its cell center and fades as it grows — the classic
 * "pow" flash burst of manga emanata, scattered to frame the OPEN center
 * rather than a single full-canvas radial impact (deliberately NOT the
 * beta-flash / screen-flash-burst look). The modulatable `ringPhase` param
 * drives the outward pulse of every emitter.
 *
 * Motion comes entirely from the host-resolved `ringPhase` param — the shader
 * and generate() contain NO time math. At ringPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * Seed-INDEPENDENT field (shader omits u_seed too) so the static output is
 * byte-matchable; hash21 mirrors lib/hash.glsl exactly.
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

const PATTERN_NAME = 'flash-ring-pulse';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Emitter lattice density — ring emitters across the shorter screen axis.
  {
    type: 'slider',
    key: 'ringScale',
    label: 'Burst Density',
    min: 2,
    max: 9,
    step: 0.5,
    defaultValue: 4,
  },
  // Ring stroke thickness (fraction of cell).
  {
    type: 'slider',
    key: 'ringThickness',
    label: 'Ring Thickness',
    min: 0.02,
    max: 0.15,
    step: 0.005,
    defaultValue: 0.05,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Ring phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). Default MUST be 0.
  {
    type: 'slider',
    key: 'ringPhase',
    label: 'Ring Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps ringPhase over one full 2π cycle per 4s loop. The
 * ring radius grows as fract(ringPhase/2π + hash), so an integer rate makes each
 * emitter fire exactly once per loop and reset seamlessly at the boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  ringPhase: {
    paramKey: 'ringPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the base, palette[1..7] are ring flashes.
export const flashRingPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Flash Ring Pulse',
  description:
    'Scattered flash-burst emitters, each firing a thin ring that expands outward and fades — manga impact emanata framing an open center for photo and text.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': single distance + ring band per pixel, no fbm / voronoi loop.
  perfScore: {
    reference: { isolated_p75_ms: 1.6, composite_4_p75_ms: 3.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./flash-ring-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringScale = getParam(options, paramDefs, 'ringScale');
      const ringThickness = getParam(options, paramDefs, 'ringThickness');
      const ringPhase = getParam(options, paramDefs, 'ringPhase');

      return {
        u_ringScale: ringScale * granularity, // granularity folded here
        u_baseRingScale: ringScale, // pre-granularity, for center anchor
        u_ringThickness: ringThickness,
        u_ringPhase: ringPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRingScale = getParam(options, paramDefs, 'ringScale');
    const ringThickness = getParam(options, paramDefs, 'ringThickness');
    const ringPhase = getParam(options, paramDefs, 'ringPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Max ring radius from the emitter center (fraction of cell).
    const maxRadius = fr(0.45);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseRingScale,
          granularity,
        );

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        // Offset from the cell CENTER → emitter sits centered in the cell.
        const lx = fr(fr(wx - cellX) - 0.5);
        const ly = fr(fr(wy - cellY) - 0.5);
        const rad = fr(Math.sqrt(fr(fr(lx * lx) + fr(ly * ly))));

        const cellHash = hash21(cellX, cellY);

        // Expanding ring: progress p ∈ [0,1), per-emitter phase offset.
        const pRaw = fr(fr(ringPhase / TWO_PI) + cellHash);
        const p = fr(pRaw - Math.floor(pRaw)); // fract
        const ringR = fr(p * maxRadius);

        // Ring band: bright where rad ≈ ringR, fading with band thickness AND
        // with progress (older / larger rings dim out).
        const distToRing = fr(Math.abs(fr(rad - ringR)));
        const covRaw = fr(1.0 - fr(distToRing / ringThickness));
        const fade = fr(1.0 - p); // dim as it expands
        const cov = fr(Math.max(covRaw, 0.0) * fade);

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
