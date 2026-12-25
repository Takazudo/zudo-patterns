/**
 * dream-cloud-float — outlined dream clouds drifting across the field.
 *
 * Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226.
 *
 * A Worley F1/F2 distance field is read per pixel; the boundary between cells
 * (where F2 − F1 is small) draws a thin OUTLINE, so the result reads as a field
 * of open-interior cloud bubbles. The whole lattice drifts horizontally via the
 * host-resolved `driftPhase` param (sawtooth → continuous directional float).
 * The interior of each cloud stays the base color (open), only the rims pick up
 * palette colors keyed by cell hash.
 *
 * Motion comes entirely from the host-resolved `driftPhase` param — the shader
 * and generate() contain NO time math. At driftPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * The CPU generate() mirrors the GLSL Worley (helpers2 voronoiF1F2) and hash
 * recipe (lib/hash.glsl iqint1 / hash21 / hash22) bit-for-bit via the shared
 * _gpu-parity-hash module, so the static fallback agrees with the GPU static
 * branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'dream-cloud-float';
const PALETTE_SIZE = 8;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Cloud density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'cloudScale',
    label: 'Cloud Density',
    min: 2,
    max: 14,
    step: 0.5,
    defaultValue: 5,
  },
  // Outline thickness — width of the rim band around each cloud boundary.
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Rim Width',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal drift offset added to the lattice X coordinate. Host pre-resolves
  // modulation into this value before calling buildUniforms / generate(). The
  // shader contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps driftPhase linearly across one full lattice cell
 * per 4s loop, producing a continuous sideways float of the cloud field. The
 * sawtooth wraps exactly at the 1-cell boundary so the seam is invisible —
 * shifting the integer lattice by exactly one cell reproduces the start frame
 * (the field is lattice-periodic in cell units). Integer rate guarantees the
 * LFO returns to its start value at loop end, so `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full lattice cell per loop → seamless drift
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// GLSL-parity Worley helper (CPU twin of helpers2.glsl voronoiF1F2)
// ─────────────────────────────────────────────────────────────────────────────
// hash21/hash22 come from the shared, audited _gpu-parity-hash module (CPU twin
// of lib/hash.glsl). voronoiF1F2 below reproduces helpers2.glsl on the CPU.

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

// scheme-mode: semantic — palette[0] is the open-interior base; 1..7 are rims.
export const dreamCloudFloat: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dream Cloud Float',
  description:
    'A field of soft, open-outlined dream clouds drifting slowly sideways across the canvas, their rims tinted in palette colors while their interiors stay open.',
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
    loadFragSource: () => import('./dream-cloud-float.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → more clouds (denser lattice).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cloudScale = getParam(options, paramDefs, 'cloudScale');
      const rimWidth = getParam(options, paramDefs, 'rimWidth');
      // Already-resolved drift phase (resolveModulatedParams ran host-side).
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      // Uniform list — keep in same order as 'uniform float …' in the .frag.
      return {
        u_cloudScale: cloudScale * granularity, // granularity folded here
        u_rimWidth: rimWidth,
        u_driftPhase: driftPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (driftPhase=0) mirrors
  // the GPU u_modActive==0.0 branch: same Worley field, same rim formula, same
  // hard floor() bucketing.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ──────────────────────────────────────────────────────────
    // The lint rule (zoom-must-be-honoured) scans this body for 'granularity'.
    // Higher granularity → more clouds, matching buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cloudScale = Math.fround(
      getParam(options, paramDefs, 'cloudScale') * granularity,
    );
    const rimWidth = getParam(options, paramDefs, 'rimWidth');

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    // Pre-parse palette colors (index 0 = open base, 1..7 = rim colors).
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Worley lattice coord: normalize by short axis, scale, then add the
        // horizontal drift to X. fround in the SAME order as the shader.
        const uvx = Math.fround(x / minDim);
        const uvy = Math.fround(y / minDim);
        const wx = Math.fround(Math.fround(uvx * cloudScale) + driftPhase);
        const wy = Math.fround(uvy * cloudScale);

        const [f1, f2, cellHash] = voronoiF1F2(wx, wy);

        // Boundary metric: F2 − F1 is small near cell borders (the cloud rim).
        const edge = Math.fround(f2 - f1);
        // Inside rim band when edge < rimWidth.
        const isRim = edge < rimWidth;

        // Rim color per cell from its hash (palette[1..7]).
        let rimIdx = Math.floor(Math.fround(cellHash * 7)) + 1;
        if (rimIdx < 1) rimIdx = 1;
        if (rimIdx > PALETTE_SIZE - 1) rimIdx = PALETTE_SIZE - 1;

        let r: number;
        let g: number;
        let b: number;
        if (isRim) {
          [r, g, b] = colors[rimIdx];
        } else {
          // Open interior + outside both stay the base color.
          r = br0;
          g = bg0;
          b = bb0;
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
