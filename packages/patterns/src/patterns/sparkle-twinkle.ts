/**
 * sparkle-twinkle — kira-kira sparkles twinkling on/off (emanata accent motif).
 *
 * Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226).
 *
 * A lattice of cells, each hosting a four-point sparkle (a soft star glyph)
 * placed at a hash-jittered point inside the cell, framing the OPEN center of
 * the canvas rather than filling it. Each sparkle has its own twinkle phase
 * (offset by the cell hash), so the field flickers on and off like kira-kira
 * sparkle emanata over a photo + text. The modulatable `twinklePhase` param
 * scrolls every sparkle through its on/off cycle.
 *
 * Motion comes entirely from the host-resolved `twinklePhase` param — the
 * shader and generate() contain NO time math. At twinklePhase=0 (neutral) the
 * CPU generate() output matches the GPU u_modActive==0.0 branch.
 *
 * The field is intentionally seed-INDEPENDENT (shader omits u_seed too) so the
 * static output visually matches (quantized mix, not bit-exact); hash21/hash22 mirror lib/hash.glsl exactly.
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

const PATTERN_NAME = 'sparkle-twinkle';
const TWO_PI = 6.28318530717958647692;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Sparkle lattice density — sparkles across the shorter screen axis.
  {
    type: 'slider',
    key: 'sparkleScale',
    label: 'Sparkle Density',
    min: 3,
    max: 14,
    step: 0.5,
    defaultValue: 7,
  },
  // Sparkle glyph radius as a fraction of cell size (visual size of each star).
  {
    type: 'slider',
    key: 'sparkleSize',
    label: 'Sparkle Size',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Twinkle phase in radians. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(). Default MUST be 0.
  {
    type: 'slider',
    key: 'twinklePhase',
    label: 'Twinkle Phase',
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
 * Sine LFO at rate=1 sweeps twinklePhase over one full 2π cycle per 4s loop.
 * Integer rate guarantees the LFO returns to its start value at the loop
 * boundary (loopable:true holds). Depth 2π = each sparkle completes exactly one
 * twinkle on/off cycle per loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinklePhase: {
    paramKey: 'twinklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Sparkle glyph — four-point star "kira" SDF-ish brightness (CPU twin of .frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Four-point sparkle brightness at local offset (dx,dy) from the sparkle center,
 * for a glyph of radius `r`. Returns a [0,1] coverage that is 1 at the center,
 * tapering along the two diagonals-free axes (a "+" / kira shape). All math runs
 * through Math.fround to mirror GPU highp float rounding.
 */
function sparkleGlyph(dx: number, dy: number, r: number): number {
  const fr = Math.fround;
  const ax = fr(Math.abs(dx));
  const ay = fr(Math.abs(dy));
  // Star metric: small along an axis, large off it → bright cross with thin arms.
  // d = min over the two arms of a tapered distance; normalised by r.
  const armX = fr(fr(ax * 3.0) + ay); // horizontal arm: thin in y
  const armY = fr(fr(ay * 3.0) + ax); // vertical arm: thin in x
  const d = fr(Math.min(armX, armY));
  const t = fr(d / r);
  // Coverage falls from 1 at center to 0 at t=1 (smooth-ish via 1 - t).
  const cov = fr(1.0 - t);
  return cov > 0 ? cov : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — palette[0] is the base, palette[1..7] are sparkles.
export const sparkleTwinkle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sparkle Twinkle',
  description:
    'Kira-kira four-point sparkles scattered around the canvas, each twinkling on and off at its own beat — sparkle emanata framing an open center for photo and text.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': single 3x3 lattice scan, no fbm / no voronoi loop.
  perfScore: {
    reference: { isolated_p75_ms: 2.0, composite_4_p75_ms: 4.0 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./sparkle-twinkle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sparkleScale = getParam(options, paramDefs, 'sparkleScale');
      const sparkleSize = getParam(options, paramDefs, 'sparkleSize');
      const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

      return {
        u_sparkleScale: sparkleScale * granularity, // granularity folded here
        u_baseSparkleScale: sparkleScale, // pre-granularity, for center anchor
        u_sparkleSize: sparkleSize,
        u_twinklePhase: twinklePhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSparkleScale = getParam(options, paramDefs, 'sparkleScale');
    const sparkleSize = getParam(options, paramDefs, 'sparkleSize');
    const twinklePhase = getParam(options, paramDefs, 'twinklePhase');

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
        // Lattice coordinate anchored about the canvas center (granularity-safe).
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseSparkleScale,
          granularity,
        );

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        const fx = fr(wx - cellX);
        const fy = fr(wy - cellY);

        // Hash-jittered sparkle center inside the cell (0.15..0.85 range).
        const [jx, jy] = hash22(cellX, cellY);
        const cx = fr(0.15 + fr(jx * 0.7));
        const cy = fr(0.15 + fr(jy * 0.7));
        const cellHash = hash21(cellX, cellY);

        // Per-cell twinkle envelope: phase offset by the cell hash so cells
        // flicker out of sync. [0,1] on/off, sharpened toward a flash.
        const twArg = fr(twinklePhase + fr(cellHash * TWO_PI));
        const tw = fr(0.5 + 0.5 * fr(Math.sin(twArg)));
        const twinkle = fr(tw * tw); // sharpen the on-peak

        // Glyph coverage at this pixel.
        const dx = fr(fx - cx);
        const dy = fr(fy - cy);
        const cov = sparkleGlyph(dx, dy, sparkleSize);

        // Bright color per cell from its hash (palette[1..7]).
        let brightIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (brightIdx < 1) brightIdx = 1;
        if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
        const [brR, brG, brB] = colors[brightIdx];

        // Static brightness: coverage gated by the twinkle envelope, hard floor
        // into 4 discrete brightness steps so the GPU static branch visually matches (not bit-exact).
        const litRaw = fr(cov * twinkle);
        const steps = 4.0;
        const litLevel = fr(Math.floor(fr(litRaw * steps)) / steps);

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
