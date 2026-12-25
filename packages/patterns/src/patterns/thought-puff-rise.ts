/**
 * thought-puff-rise — outlined thought puffs rising and fading upward.
 *
 * Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226.
 *
 * A Worley F1/F2 field draws open-interior puff outlines (same rim idea as
 * dream-cloud-float). The lattice scrolls UPWARD via the host-resolved
 * `risePhase` param (sawtooth → continuous rise). Each puff's rim color is
 * keyed by its cell hash AND a quantized vertical band, so as puffs rise they
 * step through palette tints — reading as thought puffs that change and fade as
 * they float up.
 *
 * Motion comes entirely from the host-resolved `risePhase` param — the shader
 * and generate() contain NO time math. At risePhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * CPU/GPU parity uses the shared _gpu-parity-hash module (CPU twin of
 * lib/hash.glsl) so the static fallback agrees with the GPU static branch.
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

const PATTERN_NAME = 'thought-puff-rise';
const PALETTE_SIZE = 8;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Puff density — cells across the shorter screen axis.
  {
    type: 'slider',
    key: 'puffScale',
    label: 'Puff Density',
    min: 2,
    max: 14,
    step: 0.5,
    defaultValue: 6,
  },
  // Outline thickness — width of the rim band around each puff boundary.
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Rim Width',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Vertical rise offset added to the lattice Y coordinate. Host pre-resolves
  // modulation into this value before calling buildUniforms / generate(). The
  // shader contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'risePhase',
    label: 'Rise Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps risePhase linearly across one full lattice cell
 * per 4s loop, producing a continuous upward float. Shifting the integer
 * lattice by exactly one cell reproduces the start frame (the field is
 * lattice-periodic in cell units), so the seam is invisible and `loopable:true`
 * holds. The negative-going component (because rim color steps with the
 * vertical band) keeps the visual reading as "rising". Integer rate guarantees
 * the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  risePhase: {
    paramKey: 'risePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full lattice cell per loop → seamless rise
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// GLSL-parity Worley helper (CPU twin of helpers2.glsl voronoiF1F2)
// ─────────────────────────────────────────────────────────────────────────────

/** GLSL voronoiF1F2(vec2) twin: returns [F1, F2, hash21(F1 cell)]. */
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
export const thoughtPuffRise: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Thought Puff Rise',
  description:
    'Open-outlined thought puffs that float steadily upward, their rims shifting through palette tints as they rise and fade like daydreams drifting away.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass 3x3 Worley scan per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./thought-puff-rise.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const puffScale = getParam(options, paramDefs, 'puffScale');
      const rimWidth = getParam(options, paramDefs, 'rimWidth');
      const risePhase = getParam(options, paramDefs, 'risePhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_puffScale: puffScale * granularity, // granularity folded here
        u_rimWidth: rimWidth,
        u_risePhase: risePhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const puffScale = Math.fround(
      getParam(options, paramDefs, 'puffScale') * granularity,
    );
    const rimWidth = getParam(options, paramDefs, 'rimWidth');

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const risePhase = getParam(options, paramDefs, 'risePhase');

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
        // Worley lattice coord: scale, subtract risePhase from Y so the field
        // scrolls UPWARD as risePhase grows. fround in the SAME order as shader.
        const uvx = Math.fround(x / minDim);
        const uvy = Math.fround(y / minDim);
        const wx = Math.fround(uvx * puffScale);
        const wy = Math.fround(Math.fround(uvy * puffScale) - risePhase);

        const [f1, f2, cellHash] = voronoiF1F2(wx, wy);

        // Boundary metric: small near cell borders (the puff rim).
        const edge = Math.fround(f2 - f1);
        const isRim = edge < rimWidth;

        // Rim color steps with the cell's vertical band: floor(wy) shifts the
        // index so a puff cycles palette tints as it rises (discrete = byte
        // stable). Combined with the cell hash for spatial variety.
        const cellBandY = Math.floor(wy);
        let rimIdx =
          Math.floor(Math.fround(cellHash * 7)) +
          (((cellBandY % 7) + 7) % 7) +
          1;
        rimIdx = (((rimIdx - 1) % 7) + 7) % 7 + 1; // wrap into [1,7]

        let r: number;
        let g: number;
        let b: number;
        if (isRim) {
          [r, g, b] = colors[rimIdx];
        } else {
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
