/**
 * retro-sun-grid.ts — synthwave banded sun over a perspective grid (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640.
 *
 * The iconic synthwave scene: a banded sun disc sitting on a mid-height horizon
 * (the lower half of the disc sliced by widening horizontal gaps) above a neon
 * perspective floor grid. The grid uses the 1/(horizon-y) depth projection and
 * scrolls forward via the modulatable `gridScroll` phase. The shader contains
 * NO time math — gridScroll is host-resolved per frame. (The sun bands are
 * static; only the floor grid animates.)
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

const PATTERN_NAME = 'retro-sun-grid';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridScroll',
    label: 'Grid Scroll',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Promoted hardcoded constants; defaults reproduce the old values exactly.
  // These twins do not call randomizeDefaults → 0 PRNG draws.
  {
    type: 'slider',
    key: 'gridFreq',
    label: 'Grid Frequency',
    min: 2,
    max: 20,
    step: 0.5,
    defaultValue: 8,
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
  // Sun disc radius as a fraction of canvas height. Default 0.28 ≡ old SUN_RADIUS_FRAC.
  {
    type: 'slider',
    key: 'sunRadiusFrac',
    label: 'Sun Size',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Number of horizontal slice bands across the sun's lower half. Default 6 ≡
  // old SUN_BANDS. Integer-valued → step 1 keeps the float32 uniform exact.
  {
    type: 'slider',
    key: 'sunBands',
    label: 'Sun Bands',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  gridScroll: {
    paramKey: 'gridScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const fr = Math.fround;

function lineDist(v: number): number {
  return fr(Math.abs(fr(v - Math.round(v))));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  let t = fr((x - edge0) / (edge1 - edge0));
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return fr(t * t * fr(3 - fr(2 * t)));
}

function fract(v: number): number {
  return fr(v - Math.floor(v));
}

/** Floor grid glow below the horizon. */
function floorGlow(
  x: number,
  y: number,
  width: number,
  horizonY: number,
  gridFreq: number,
  lineHalf: number,
  scroll: number,
  depthC: number,
): number {
  if (y <= horizonY) return 0;
  const centerX = fr(width * 0.5);
  const depth = fr(depthC / fr((y - horizonY) / width));
  const worldX = fr(fr(x - centerX) / width * depth * gridFreq);
  const worldZ = fr(fr(depth * gridFreq) + scroll);
  const glowX = smoothstep(lineHalf, 0, lineDist(worldX));
  const glowZ = smoothstep(lineHalf, 0, lineDist(worldZ));
  let glow = Math.max(glowX, glowZ);
  const fog = smoothstep(0, 1.2, fr(1.0 / fr(1.0 + depth * 0.6)));
  return fr(glow * fog);
}

/**
 * Sun disc fill at pixel (x, y) above the horizon. Returns [0,1] coverage. The
 * lower half of the disc is sliced by widening horizontal gaps (band index
 * grows toward the horizon). The sun is centered horizontally, sitting on the
 * horizon.
 */
function sunFill(
  x: number,
  y: number,
  width: number,
  height: number,
  horizonY: number,
  sunRadiusFrac: number,
  sunBands: number,
): number {
  if (y > horizonY) return 0;
  const centerX = fr(width * 0.5);
  const radius = fr(height * sunRadiusFrac);
  const dx = fr(x - centerX);
  const dy = fr(y - horizonY); // negative above horizon
  const dist = fr(Math.sqrt(fr(dx * dx + dy * dy)));
  if (dist > radius) return 0;

  // Soft disc edge.
  let cover = smoothstep(radius, fr(radius - 2.0), dist);

  // Horizontal slice gaps over the LOWER part of the disc (near the horizon).
  // band coordinate measured upward from the horizon, normalized by radius.
  const up = fr(-dy / radius); // 0 at horizon, 1 at disc top
  // Gaps appear where up is small; spacing widens upward (classic look).
  const bandPos = fr(up * sunBands);
  const gap = up < 0.55 ? (fract(bandPos) < 0.45 ? 0 : 1) : 1;
  cover = fr(cover * gap);
  return cover;
}

// scheme-mode: indexed — banded sun + neon grid over a dark background
export const retroSunGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Sun Grid',
  description: 'Synthwave banded sun above a neon perspective grid',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid math + one sqrt for the disc per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-sun-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const gridScroll = getParam(options, paramDefs, 'gridScroll');
      const gridFreq = getParam(options, paramDefs, 'gridFreq');
      const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
      const depthC = getParam(options, paramDefs, 'depthC');
      const sunRadiusFrac = getParam(options, paramDefs, 'sunRadiusFrac');
      const sunBands = getParam(options, paramDefs, 'sunBands');
      return {
        u_gridFreq: gridFreq * granularity,
        u_lineWidth: lineWidth,
        u_gridScroll: gridScroll,
        u_horizonFrac: horizonFrac,
        u_depthC: depthC,
        u_sunRadiusFrac: sunRadiusFrac,
        u_sunBands: sunBands,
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
    const sunRadiusFrac = getParam(options, paramDefs, 'sunRadiusFrac');
    const sunBands = getParam(options, paramDefs, 'sunBands');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const sunTop = hexToRgb(paletteAt(colorScheme, 4));
    const sunBot = hexToRgb(paletteAt(colorScheme, 1));
    const gridNeon = hexToRgb(paletteAt(colorScheme, 6));

    const horizonY = Math.round(height * horizonFrac);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Sun vertical gradient factor (top of disc → sunTop, horizon → sunBot).
      const tSun = horizonY > 0 ? Math.max(0, Math.min(1, y / horizonY)) : 0;
      const sr = sunTop[0] + (sunBot[0] - sunTop[0]) * tSun;
      const sg = sunTop[1] + (sunBot[1] - sunTop[1]) * tSun;
      const sb = sunTop[2] + (sunBot[2] - sunTop[2]) * tSun;
      for (let x = 0; x < width; x++) {
        const sun = sunFill(x, y, width, height, horizonY, sunRadiusFrac, sunBands);
        const grid = floorGlow(x, y, width, horizonY, gridFreq, lineWidth, gridScroll, depthC);

        // Composite: background, then grid neon, then sun on top.
        let r = bg[0] + (gridNeon[0] - bg[0]) * grid;
        let g = bg[1] + (gridNeon[1] - bg[1]) * grid;
        let b = bg[2] + (gridNeon[2] - bg[2]) * grid;
        r = r + (sr - r) * sun;
        g = g + (sg - g) * sun;
        b = b + (sb - b) * sun;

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
