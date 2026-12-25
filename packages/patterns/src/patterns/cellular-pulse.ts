/**
 * cellular-pulse — pulsing Worley distance rings (bioluminescent throb).
 *
 * GLSL Animated Patterns epic pgen#2522, Wave 3 / pgen#2533.
 *
 * A Worley F1 distance field is rendered as concentric brightness bands inside
 * each cell. Cells pulse on a travelling wave: each cell's pulse phase is offset
 * by its hash AND its lattice position, so the whole field throbs like
 * bioluminescence. The modulatable `pulsePhase` param scrolls that wave across
 * the cells. Dark base (palette[0]), bright palette pulses (palette[1..7]).
 *
 * Motion comes entirely from the host-resolved `pulsePhase` param — the shader
 * and generate() contain NO time math. At pulsePhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * The CPU generate() mirrors the GLSL Worley (helpers2 voronoiF1F2) and hash
 * recipe (lib/hash.glsl iqint1 / hash21 / hash22) bit-for-bit so the static
 * fallback agrees with the GPU static branch.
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

const PATTERN_NAME = 'cellular-pulse';
const TWO_PI = 6.28318530717958647692;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Worley cell density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  // Concentric brightness bands inside each cell's F1 distance field.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 4,
  },
  // Spatial frequency of the travelling pulse wave across the lattice.
  {
    type: 'slider',
    key: 'waveScale',
    label: 'Wave Scale',
    min: 0.1,
    max: 3,
    step: 0.05,
    defaultValue: 0.9,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Pulse phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math — it
  // just reads u_pulsePhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is the neutral
  // scale for the pre-granularity output.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sine LFO at rate=1 sweeps pulsePhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees the LFO returns to its start value at the loop
 * boundary, so loopable:true holds. Depth 2π = one complete period of the
 * per-cell sin() pulse, so every cell completes one full throb per loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full pulse cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// GLSL-parity Worley helpers (CPU twin of helpers2.glsl)
// ─────────────────────────────────────────────────────────────────────────────
// hash21/hash22 come from the shared, audited _gpu-parity-hash module (CPU twin
// of lib/hash.glsl). The voronoiF1F2 below reproduces helpers2.glsl on the CPU.

/**
 * GLSL voronoiF1F2(vec2) twin: returns [F1, F2, hash21(F1 cell)].
 * 3x3 neighbourhood scan over hash22-scattered feature points. All arithmetic
 * is run through Math.fround to mirror GPU highp float rounding.
 */
function voronoiF1F2(px: number, py: number): [number, number, number] {
  const baseX = Math.floor(px);
  const baseY = Math.floor(py);
  const fx = Math.fround(px - baseX);
  const fy = Math.fround(py - baseY);

  let f1 = 8.0;
  let f2 = 8.0;
  let f1cx = baseX;
  let f1cy = baseY;

  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cellX = baseX + i;
      const cellY = baseY + j;
      const [hx, hy] = hash22(cellX, cellY);
      const featX = Math.fround(i + hx);
      const featY = Math.fround(j + hy);
      const dx = Math.fround(featX - fx);
      const dy = Math.fround(featY - fy);
      const d = Math.fround(Math.sqrt(Math.fround(dx * dx + dy * dy)));
      if (d < f1) {
        f2 = f1;
        f1 = d;
        f1cx = cellX;
        f1cy = cellY;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }

  return [f1, f2, hash21(f1cx, f1cy)];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — palette[0] is the dark base, palette[1..7] pulse.
export const cellularPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cellular Pulse',
  description:
    'A field of cell-like shapes outlined by glowing concentric rings that swell and fade as a pulse of light travels across them, like bioluminescent plankton lighting up.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass 3x3 Worley scan (voronoiF1F2) per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./cellular-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → more cells (denser lattice).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const waveScale = getParam(options, paramDefs, 'waveScale');
      // Already-resolved pulse phase (resolveModulatedParams ran host-side).
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      // Uniform list — keep in same order as 'uniform float …' in the .frag.
      // u_baseCellScale is the PRE-granularity scale; the shader needs it to
      // anchor the granularity zoom about the canvas center (see the .frag's
      // "Granularity Root Point" block + pattern-spec). u_cellScale stays the
      // folded scale so the rest of the field math is unchanged.
      return {
        u_cellScale: cellScale * granularity, // granularity folded here
        u_baseCellScale: cellScale, // pre-granularity scale, for center anchor
        u_ringCount: ringCount,
        u_waveScale: waveScale,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (pulsePhase=0) mirrors
  // the GPU u_modActive==0.0 branch: same Worley field, same pulse formula, same
  // hard floor() band bucketing.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Higher granularity → more cells, matching buildUniforms. The granularity
    // scale is anchored about the CANVAS CENTER (not the top-left) via
    // centeredCoord below — see pattern-spec §"Granularity Root Point". At
    // granularity=1 the recenter term vanishes (identity-at-1).
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const waveScale = getParam(options, paramDefs, 'waveScale');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    // At pulsePhase=0: static output (matches GPU u_modActive==0.0 branch).
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    // The Worley field is intentionally seed-INDEPENDENT (the shader omits
    // u_seed too — host u_seed has no CPU equal), so this static output is
    // byte-matchable against the GPU u_modActive==0.0 branch. The iqint1 /
    // hash21 / hash22 / voronoiF1F2 twins above mirror lib/hash.glsl + helpers2.

    // Pre-parse palette colors (index 0 = base, 1..7 = bright pulses).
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
        // Worley lattice coord, anchored about the canvas center so granularity
        // scales the field symmetrically (centeredCoord folds the (g−1)-shaped
        // recenter in the SAME float32 order as the .frag GPU idiom). At
        // granularity=1 this reduces to (x/minDim)*cellScale exactly.
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseCellScale,
          granularity,
        );

        const [f1, , cellHash] = voronoiF1F2(wx, wy);

        // Integer cell id for the travelling wave offset.
        const cellIdX = Math.floor(wx);
        const cellIdY = Math.floor(wy);

        // Travelling pulse wave (same formula as the shader). fround every
        // intermediate so the float32 GPU path and this CPU path agree at band
        // / color bucket boundaries (the GPU runs all of this in float32).
        const wavePos = Math.fround(
          Math.fround(cellIdX * 0.7 + cellIdY * 0.3) * waveScale,
        );
        const pulseArg = Math.fround(
          pulsePhase + wavePos + Math.fround(cellHash * TWO_PI),
        );
        const pulse = Math.fround(0.5 + 0.5 * Math.fround(Math.sin(pulseArg)));

        // Concentric bands from the F1 distance field, hard floor() bucketing.
        const ringValue = Math.fround(f1 * ringCount);
        const bandF = Math.floor(ringValue);
        const band = ((bandF % 2) + 2) % 2; // 0 or 1 — ring on/off
        const bandLit = band < 1 ? 1.0 : 0.4;
        const litLevel = Math.fround(pulse * bandLit);

        // Bright color per cell from its hash (palette[1..7]). fround the
        // product so int(cellHash*7) buckets identically to the GPU.
        let brightIdx = Math.floor(Math.fround(cellHash * 7)) + 1;
        if (brightIdx < 1) brightIdx = 1;
        if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
        const [brR, brG, brB] = colors[brightIdx];

        // mix(base, bright, litLevel)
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
