/**
 * mellow-cloud-sway — soft open-outlined clouds gently swaying side to side.
 *
 * Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226.
 *
 * A Worley F1/F2 field draws open-interior cloud outlines (same rim idea as
 * dream-cloud-float). Instead of a one-way drift, each row of the lattice is
 * displaced horizontally by sin(uvy * swayFreq + swayPhase) * swayAmount, so the
 * field sways gently back and forth. The host-resolved `swayPhase` param drives
 * the motion with a smooth sine LFO.
 *
 * Motion comes entirely from the host-resolved `swayPhase` param — the shader
 * and generate() contain NO time math. At swayPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch (the row sway from
 * sin(uvy*swayFreq) is part of the static frame; the param only animates it).
 *
 * CPU/GPU parity uses the shared _gpu-parity-hash module (CPU twin of
 * lib/hash.glsl); all sway arithmetic is run through Math.fround so the CPU
 * static frame byte-matches the GPU static branch.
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

const PATTERN_NAME = 'mellow-cloud-sway';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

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
    max: 12,
    step: 0.5,
    defaultValue: 4.5,
  },
  // Outline thickness — width of the rim band around each cloud boundary.
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Rim Width',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.2,
  },
  // Sway amount — horizontal displacement amplitude (in lattice units).
  {
    type: 'slider',
    key: 'swayAmount',
    label: 'Sway Amount',
    min: 0,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Sway frequency — vertical wavelength of the row displacement.
  {
    type: 'slider',
    key: 'swayFreq',
    label: 'Sway Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Sway phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). The shader contains NO time math.
  // Default MUST be 0 (neutral = static output, Convention 2).
  {
    type: 'slider',
    key: 'swayPhase',
    label: 'Sway Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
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
 * Sine LFO at rate=1 sweeps swayPhase over one full 2π cycle per 4s loop, so
 * the whole cloud field eases left then right and returns exactly to start. The
 * integer rate + 2π depth guarantee the sin() argument advances a whole period,
 * so `loopable: true` holds with an invisible seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swayPhase: {
    paramKey: 'swayPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full sway cycle per loop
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
export const mellowCloudSway: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mellow Cloud Sway',
  description:
    'Soft, open-outlined clouds that sway gently from side to side in a slow, mellow drift, their rims washed in palette tints while their centers stay open.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': single-pass 3x3 Worley scan + one sin() per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 4.8, composite_4_p75_ms: 9.5 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./mellow-cloud-sway.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cloudScale = getParam(options, paramDefs, 'cloudScale');
      const rimWidth = getParam(options, paramDefs, 'rimWidth');
      const swayAmount = getParam(options, paramDefs, 'swayAmount');
      const swayFreq = getParam(options, paramDefs, 'swayFreq');
      const swayPhase = getParam(options, paramDefs, 'swayPhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cloudScale: cloudScale * granularity, // granularity folded here
        u_rimWidth: rimWidth,
        u_swayAmount: swayAmount,
        u_swayFreq: swayFreq,
        u_swayPhase: swayPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for the key). Same fold as buildUniforms.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cloudScale = Math.fround(
      getParam(options, paramDefs, 'cloudScale') * granularity,
    );
    const rimWidth = getParam(options, paramDefs, 'rimWidth');
    const swayAmount = getParam(options, paramDefs, 'swayAmount');
    const swayFreq = getParam(options, paramDefs, 'swayFreq');

    // Motion param: default 0 ⇒ static frame. Host pre-resolves when modulated.
    const swayPhase = getParam(options, paramDefs, 'swayPhase');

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
        const uvx = Math.fround(x / minDim);
        const uvy = Math.fround(y / minDim);

        // Per-row horizontal sway: sin(uvy*swayFreq + swayPhase)*swayAmount.
        // fround in the SAME order as the shader so the static frame matches.
        const swayArg = Math.fround(Math.fround(uvy * swayFreq) + swayPhase);
        const sway = Math.fround(Math.fround(Math.sin(swayArg)) * swayAmount);

        const wx = Math.fround(Math.fround(uvx * cloudScale) + sway);
        const wy = Math.fround(uvy * cloudScale);

        const [f1, f2, cellHash] = voronoiF1F2(wx, wy);

        const edge = Math.fround(f2 - f1);
        const isRim = edge < rimWidth;

        let rimIdx = Math.floor(Math.fround(cellHash * 7)) + 1;
        if (rimIdx < 1) rimIdx = 1;
        if (rimIdx > PALETTE_SIZE - 1) rimIdx = PALETTE_SIZE - 1;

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
