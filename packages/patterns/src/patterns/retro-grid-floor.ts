/**
 * retro-grid-floor.ts — synthwave neon floor grid receding to a horizon (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640.
 *
 * A single neon perspective grid covering the floor region below a mid-height
 * horizon. Depth is the classic 1/(horizon-y) projection: rows of grid lines
 * bunch up toward the horizon while world-X lines fan out. Brightness fades
 * with depth (fog) toward the horizon. Motion comes from a modulatable phase
 * param (`gridScroll`) that scrolls the depth lines forward — the shader
 * contains NO time math, gridScroll is host-resolved per frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'retro-grid-floor';

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Forward scroll of the depth grid lines (in grid periods). Host pre-resolves
  // modulation into this value. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'gridScroll',
    label: 'Grid Scroll',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // Line thickness (glow half-width) as a fraction of a grid period.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural, no motion case).
  // These twins do not call randomizeDefaults, so the draw count is naturally
  // zero — seedRandomize:false also keeps getEffectiveParams() neutral.
  //
  // Base grid frequency (lines per unit of normalized world space). Folded with
  // granularity into the grid scale (u_gridFreq = gridFreq * granularity).
  // Default 8 ≡ old BASE_GRID_FREQ.
  {
    type: 'slider',
    key: 'gridFreq',
    label: 'Grid Frequency',
    min: 2,
    max: 20,
    step: 0.5,
    defaultValue: 8,
  },
  // Horizon position as a fraction of canvas height from the top. Default 0.5 ≡
  // old HORIZON_FRAC (~mid height).
  {
    type: 'slider',
    key: 'horizonFrac',
    label: 'Horizon',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Depth projection constant: depth = depthC / (horizonY - y). Tunes how fast
  // the floor recedes. Default 0.35 ≡ old DEPTH_C.
  {
    type: 'slider',
    key: 'depthC',
    label: 'Perspective',
    min: 0.1,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps gridScroll over one full grid period per 4s
 * loop. The grid line glow is periodic in the scroll coordinate (period 1.0),
 * so wrapping at integer rate keeps the seam invisible (loopable).
 */
const defaultModulations: Record<string, ParamModulation> = {
  gridScroll: {
    paramKey: 'gridScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full grid period per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared perspective-grid glow math (must match retro-grid-floor.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

const fr = Math.fround;

/** Distance of `v` to the nearest integer line, in [0, 0.5]. */
function lineDist(v: number): number {
  return fr(Math.abs(fr(v - Math.round(v))));
}

/** smoothstep(edge0, edge1, x) mirroring GLSL semantics. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  let t = fr((x - edge0) / (edge1 - edge0));
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return fr(t * t * fr(3 - fr(2 * t)));
}

/**
 * Floor-grid neon glow at pixel (x, y). Returns { glow, depth } where glow in
 * [0,1] is the line intensity (already fog-faded) and depth grows toward the
 * horizon. y measured from top, horizonY in pixels. Returns glow 0 above the
 * horizon (sky region).
 */
function floorGlow(
  x: number,
  y: number,
  width: number,
  horizonY: number,
  gridFreq: number,
  lineHalf: number,
  scroll: number,
  depthC: number,
): { glow: number; depth: number } {
  // Only the floor region (below the horizon) has a grid.
  if (y <= horizonY) return { glow: 0, depth: 0 };

  const centerX = fr(width * 0.5);
  // Perspective depth: large near the horizon, small near the viewer.
  const depth = fr(depthC / fr((y - horizonY) / (width)));
  // World coordinates.
  const worldX = fr(fr(x - centerX) / (width) * depth * gridFreq);
  const worldZ = fr(fr(depth * gridFreq) + scroll);

  // Glow from the nearer of the two line families.
  const dx = lineDist(worldX);
  const dz = lineDist(worldZ);
  const glowX = smoothstep(lineHalf, 0, dx);
  const glowZ = smoothstep(lineHalf, 0, dz);
  let glow = Math.max(glowX, glowZ);

  // Fog: fade glow toward the horizon (large depth → dim).
  const fog = smoothstep(0, 1.2, fr(1.0 / fr(1.0 + depth * 0.6)));
  glow = fr(glow * fog);

  return { glow, depth };
}

// scheme-mode: indexed — neon lines drawn over a dark background
export const retroGridFloor: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Grid Floor',
  description: 'Synthwave neon grid receding to a horizon — single perspective floor',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few divides, abs/round, two smoothsteps per pixel; no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-grid-floor.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const gridScroll = getParam(options, paramDefs, 'gridScroll');
      const gridFreq = getParam(options, paramDefs, 'gridFreq');
      const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
      const depthC = getParam(options, paramDefs, 'depthC');
      // Uniform list — same order as 'uniform float …' in retro-grid-floor.frag.
      return {
        u_gridFreq: gridFreq * granularity, // gridFreq + granularity folded here
        u_lineWidth: lineWidth,
        u_gridScroll: gridScroll, // already-resolved phase
        u_horizonFrac: horizonFrac,
        u_depthC: depthC,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridFreqParam = getParam(options, paramDefs, 'gridFreq');
    const gridFreq = gridFreqParam * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const gridScroll = getParam(options, paramDefs, 'gridScroll');
    const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
    const depthC = getParam(options, paramDefs, 'depthC');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    // Two neon hues from the foreground palette.
    const neonA = hexToRgb(paletteAt(colorScheme, 1));
    const neonB = hexToRgb(paletteAt(colorScheme, 4));

    const horizonY = Math.round(height * horizonFrac);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Blend neon hue by vertical position for a gradient look.
      const t = height > 1 ? y / (height - 1) : 0;
      const nr = neonA[0] + (neonB[0] - neonA[0]) * t;
      const ng = neonA[1] + (neonB[1] - neonA[1]) * t;
      const nb = neonA[2] + (neonB[2] - neonA[2]) * t;
      for (let x = 0; x < width; x++) {
        const { glow } = floorGlow(x, y, width, horizonY, gridFreq, lineWidth, gridScroll, depthC);
        const r = bg[0] + (nr - bg[0]) * glow;
        const g = bg[1] + (ng - bg[1]) * glow;
        const b = bg[2] + (nb - bg[2]) * glow;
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
