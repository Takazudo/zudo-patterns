/**
 * ribbon-bands.ts — animated GLSL pattern: flowing silk ribbon bands
 *
 * Smooth horizontal ribbon bands stacked vertically. Each band's centre line
 * undulates with an offset sine + fbm so adjacent ribbons ripple out of phase
 * like flowing silk; soft per-band shading (brightest at the centre, darker at
 * the edges) gives each band a rounded 3D ribbon feel. Bands are palette-coloured
 * (foreground colours 1..7). Motion comes from a modulatable `flowPhase` param
 * that streams the undulation sideways so the ribbons flow.
 *
 * Contract: animated GPU pattern per
 *   docs/animated-glsl-pattern-authoring.md
 *
 * - phase carrier: `flowPhase` (modulatable, default 0)
 * - B-type granularity slider (`granularity`, granularity:true, default 1)
 * - defaultModulations: sine LFO on flowPhase, rate=1 → ~4s seamless loop
 * - CPU generate() required (Node CLI / no-WebGL2 fallback + static reference)
 * - NO time math in the shader — it reads host-resolved u_flowPhase
 * - u_modActive==0.0 static branch byte-matches the CPU generate() owner pick;
 *   u_modActive==1.0 may mix() across the band seam for smoother animation.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  hexToRgb,
  paletteAt,
  createNoise2D,
  fbm,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'ribbon-bands';

const TWO_PI = Math.PI * 2;

// Foreground palette indices the ribbons cycle through (palette[0] is unused
// background; ribbons fill the whole canvas, so colours 1..7 are used).
const N_RIBBONS = 7;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of ribbon bands stacked vertically (before granularity fold).
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  // Undulation amplitude as a fraction of one band height.
  {
    type: 'slider',
    key: 'undulation',
    label: 'Undulation',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.28,
  },
  // fbm contribution to the ripple — adds irregular silk-like flutter.
  {
    type: 'slider',
    key: 'silkiness',
    label: 'Silkiness',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.12,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Flow phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(); the shader contains NO time math.
  // Default MUST be 0 (neutral = static output). Streams the undulation sideways
  // so the ribbons flow like silk.
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Higher granularity → more, thinner ribbons + finer fbm detail. Excluded from
  // rand() consumption so adding it preserves per-seed byte-identity.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1, depth=2π sweeps flowPhase through one full sine period
 * per 4s loop. Integer rate guarantees the value returns to its start at the
 * loop boundary (loopable:true). In the shader/CPU formula flowPhase streams the
 * per-band undulation sideways, so the ribbons appear to flow.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full cycle per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared ribbon math (mirrored in ribbon-bands.frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Vertical centre offset (in band-heights) of band `bi` at horizontal coord `u`.
 * Offset sine + fbm so adjacent ribbons ripple out of phase. `flowPhase` streams
 * the whole undulation sideways. Mirrors bandOffset() in the .frag.
 */
function bandOffset(
  noise: (x: number, y: number) => number,
  bi: number,
  u: number,
  undulation: number,
  silkiness: number,
  flowPhase: number,
): number {
  const perBand = bi * 1.7;
  const wave = Math.sin(u * TWO_PI * 1.5 + perBand + flowPhase) * undulation;
  // fbm() already returns a ~zero-mean value in [-1, 1] (see core/noise.ts), so
  // it is used directly — no recenter — for a symmetric silk-like flutter.
  const silk = fbm(noise, u * 2.5 + flowPhase * 0.15, bi * 0.5 + 3.7, 4) * silkiness;
  return wave + silk;
}

/** Soft per-band shading — brightest at the centre line. Mirrors bandShade(). */
function bandShade(distBands: number): number {
  const edge = Math.max(0, Math.min(1, 1 - Math.abs(distBands) * 2));
  return 0.45 + 0.55 * edge * edge;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — ribbons cycle through fg palette[1..7]
export const ribbonBands: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ribbon Bands',
  description:
    'Flowing horizontal silk ribbon bands — undulating, softly shaded palette bands that stream sideways',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': a 4-octave fbm() is sampled per band (authoring guide §10
  // classes any fbm as 'medium'); the per-column band-offset cache keeps the
  // CPU cost modest but the per-pixel ALU is fbm-bound like sibling `aurora`.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./ribbon-bands.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const undulation = getParam(options, paramDefs, 'undulation');
      const silkiness = getParam(options, paramDefs, 'silkiness');
      // Host already ran resolveModulatedParams — flowPhase is per-frame.
      const flowPhase = getParam(options, paramDefs, 'flowPhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_bandCount: bandCount * granularity, // granularity folded here
        u_undulation: undulation,
        u_silkiness: silkiness,
        u_flowPhase: flowPhase, // already-resolved phase
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. Static output (flowPhase=0) matches the
  // GPU u_modActive==0.0 branch in structure (fbm differs across backends —
  // documented DELTA — but the owner-pick + shading strategy is identical).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;

    // Granularity: more + thinner ribbons and finer fbm at higher values.
    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount') * granularity;
    const undulation = getParam(options, paramDefs, 'undulation');
    const silkiness = getParam(options, paramDefs, 'silkiness');

    // Motion param (default 0). When a modulation is active the host pre-pass
    // has already resolved this to the per-frame value. At flowPhase=0: static.
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    // Deterministic noise field from the seed-derived PRNG.
    const noise = createNoise2D(rand);

    // Ribbon colours — foreground palette 1..7.
    const ribbonColors: [number, number, number][] = [];
    for (let i = 0; i < N_RIBBONS; i++) {
      ribbonColors.push(hexToRgb(paletteAt(colorScheme, i + 1)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // A band's undulated centre depends only on (bandIndex, u) — not on y — so
    // for each column compute every needed band centre once, then reuse it down
    // the column. Band indices range over [-1, ceil(bandCount)] (the y-loop's
    // `nearest` spans 0..floor(bandCount) and the owner scan looks at ±1).
    const loBand = -1;
    const hiBand = Math.ceil(bandCount) + 1;
    const nBands = hiBand - loBand + 1;
    const centres = new Float64Array(nBands); // centre per band index, this column
    const denomY = Math.max(1, height - 1);
    const denomX = Math.max(1, width - 1);

    for (let x = 0; x < width; x++) {
      const u = x / denomX;
      // Precompute undulated band centres for this column.
      for (let bi = loBand; bi <= hiBand; bi++) {
        centres[bi - loBand] =
          bi + 0.5 + bandOffset(noise, bi, u, undulation, silkiness, flowPhase);
      }

      for (let y = 0; y < height; y++) {
        // v: 0 at top, 1 at bottom (matches the GL-flipped shader coordinate).
        const bandPos = (y / denomY) * bandCount;
        const nearest = Math.floor(bandPos);

        // Find the owning band: the band whose undulated centre is closest.
        let bestDist = Infinity;
        let owner = nearest;
        for (let k = -1; k <= 1; k++) {
          const bi = nearest + k;
          const ci = bi - loBand;
          if (ci < 0 || ci >= nBands) continue;
          const d = bandPos - centres[ci];
          if (Math.abs(d) < Math.abs(bestDist)) {
            bestDist = d;
            owner = bi;
          }
        }

        const shade = bandShade(bestDist);

        // Owner pick — cyclic through the 7 fg ribbon colours (hard floor()).
        const idx = ((owner % N_RIBBONS) + N_RIBBONS) % N_RIBBONS;
        const [cr, cg, cb] = ribbonColors[idx];

        const di = (y * width + x) * 4;
        data[di] = Math.round(cr * shade);
        data[di + 1] = Math.round(cg * shade);
        data[di + 2] = Math.round(cb * shade);
        data[di + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
