/**
 * retro-dot-perspective.ts — synthwave receding dot lattice (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640.
 *
 * A neon dot lattice on a perspective floor below a mid-height horizon: dots sit
 * at the intersections of the perspective grid, growing larger toward the viewer
 * and shrinking toward the horizon (size by depth). The lattice scrolls forward
 * via the modulatable `dotScroll` phase. The shader contains NO time math —
 * dotScroll is host-resolved per frame.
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

const PATTERN_NAME = 'retro-dot-perspective';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotScroll',
    label: 'Dot Scroll',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // Dot size multiplier.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.5,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Promoted hardcoded constants; defaults reproduce the old values exactly.
  // These twins do not call randomizeDefaults → 0 PRNG draws.
  //
  // Base lattice frequency. Folded with granularity (u_gridFreq = gridFreq *
  // granularity). Default 7 ≡ old BASE_GRID_FREQ.
  {
    type: 'slider',
    key: 'gridFreq',
    label: 'Lattice Frequency',
    min: 2,
    max: 18,
    step: 0.5,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'horizonFrac',
    label: 'Horizon',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'depthC',
    label: 'Perspective',
    min: 0.1,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Dot radius as a fraction of a lattice cell (in world units). Default 0.22 ≡
  // old DOT_RADIUS.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  dotScroll: {
    paramKey: 'dotScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full lattice period per loop
  },
};

const fr = Math.fround;

function smoothstep(edge0: number, edge1: number, x: number): number {
  let t = fr((x - edge0) / (edge1 - edge0));
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return fr(t * t * fr(3 - fr(2 * t)));
}

/** Signed distance from `v` to the nearest integer, in [0, 0.5]. */
function cellDist(v: number): number {
  return fr(Math.abs(fr(v - Math.round(v))));
}

/**
 * Dot-lattice glow at pixel (x, y). Returns 0 above the horizon. A dot sits at
 * each (worldX, worldZ) integer intersection; its on-screen presence is
 * smoothstepped by distance to the nearest lattice node, with radius scaled by
 * depth (closer = bigger) and the dotSize knob.
 */
function dotGlow(
  x: number,
  y: number,
  width: number,
  horizonY: number,
  gridFreq: number,
  dotSize: number,
  scroll: number,
  depthC: number,
  dotRadius: number,
): number {
  if (y <= horizonY) return 0;
  const centerX = fr(width * 0.5);
  const depth = fr(depthC / fr((y - horizonY) / width));
  const worldX = fr(fr(x - centerX) / width * depth * gridFreq);
  const worldZ = fr(fr(depth * gridFreq) + scroll);

  const du = cellDist(worldX);
  const dv = cellDist(worldZ);
  const d = fr(Math.sqrt(fr(du * du + dv * dv)));

  // Radius shrinks with depth (closer rows have bigger dots).
  const radius = fr(dotRadius * dotSize * fr(1.0 / fr(1.0 + depth * 0.5)));
  let glow = smoothstep(radius, fr(radius * 0.4), d);

  const fog = smoothstep(0, 1.2, fr(1.0 / fr(1.0 + depth * 0.6)));
  return fr(glow * fog);
}

// scheme-mode: indexed — neon dot lattice over a dark background
export const retroDotPerspective: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Dot Perspective',
  description: 'Synthwave receding dot lattice — perspective dots sized by depth',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid math + one sqrt + one smoothstep per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-dot-perspective.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const dotScroll = getParam(options, paramDefs, 'dotScroll');
      const gridFreq = getParam(options, paramDefs, 'gridFreq');
      const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
      const depthC = getParam(options, paramDefs, 'depthC');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      return {
        u_gridFreq: gridFreq * granularity, // gridFreq + granularity folded here
        u_dotSize: dotSize,
        u_dotScroll: dotScroll,
        u_horizonFrac: horizonFrac,
        u_depthC: depthC,
        u_dotRadius: dotRadius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridFreqParam = getParam(options, paramDefs, 'gridFreq');
    const gridFreq = gridFreqParam * granularity;
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const dotScroll = getParam(options, paramDefs, 'dotScroll');
    const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
    const depthC = getParam(options, paramDefs, 'depthC');
    const dotRadius = getParam(options, paramDefs, 'dotRadius');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const neonNear = hexToRgb(paletteAt(colorScheme, 1));
    const neonFar = hexToRgb(paletteAt(colorScheme, 6));

    const horizonY = Math.round(height * horizonFrac);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Hue blend by vertical position (near viewer → neonNear, horizon → neonFar).
      const t = height > 1 ? y / (height - 1) : 0;
      const nr = neonFar[0] + (neonNear[0] - neonFar[0]) * t;
      const ng = neonFar[1] + (neonNear[1] - neonFar[1]) * t;
      const nb = neonFar[2] + (neonNear[2] - neonFar[2]) * t;
      for (let x = 0; x < width; x++) {
        const glow = dotGlow(x, y, width, horizonY, gridFreq, dotSize, dotScroll, depthC, dotRadius);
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
