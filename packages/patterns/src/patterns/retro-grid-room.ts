/**
 * retro-grid-room.ts — synthwave floor grid + mirrored ceiling grid (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640.
 *
 * Two neon perspective grids meeting at a mid-height horizon: a floor grid
 * receding downward and a mirrored ceiling grid receding upward, forming a
 * "tunnel room". Both share the same 1/(distance-to-horizon) projection, fog
 * fade, and forward scroll (`gridScroll`). The shader contains NO time math —
 * gridScroll is host-resolved per frame.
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

const PATTERN_NAME = 'retro-grid-room';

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

/**
 * Perspective grid glow for one half-plane. `dist` is the pixel's vertical
 * distance from the horizon (always >= 0); the floor and ceiling pass the same
 * dist so the ceiling is a perfect mirror. Returns glow in [0,1].
 */
function halfGlow(
  x: number,
  dist: number,
  width: number,
  gridFreq: number,
  lineHalf: number,
  scroll: number,
  depthC: number,
): number {
  if (dist <= 0) return 0;
  const centerX = fr(width * 0.5);
  const depth = fr(depthC / fr(dist / width));
  const worldX = fr(fr(x - centerX) / width * depth * gridFreq);
  const worldZ = fr(fr(depth * gridFreq) + scroll);
  const glowX = smoothstep(lineHalf, 0, lineDist(worldX));
  const glowZ = smoothstep(lineHalf, 0, lineDist(worldZ));
  let glow = Math.max(glowX, glowZ);
  const fog = smoothstep(0, 1.2, fr(1.0 / fr(1.0 + depth * 0.6)));
  return fr(glow * fog);
}

// scheme-mode: indexed — neon grids over a dark background
export const retroGridRoom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Grid Room',
  description: 'Synthwave floor grid plus mirrored ceiling grid — perspective tunnel',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': two perspective-grid evaluations per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-grid-room.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const gridScroll = getParam(options, paramDefs, 'gridScroll');
      const gridFreq = getParam(options, paramDefs, 'gridFreq');
      const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
      const depthC = getParam(options, paramDefs, 'depthC');
      return {
        u_gridFreq: gridFreq * granularity,
        u_lineWidth: lineWidth,
        u_gridScroll: gridScroll,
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
    const floorNeon = hexToRgb(paletteAt(colorScheme, 1));
    const ceilNeon = hexToRgb(paletteAt(colorScheme, 5));

    const horizonY = Math.round(height * horizonFrac);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const onFloor = y > horizonY;
      // Distance from horizon (mirror): floor uses y-horizon, ceiling horizon-y.
      const dist = onFloor ? y - horizonY : horizonY - y;
      const neon = onFloor ? floorNeon : ceilNeon;
      for (let x = 0; x < width; x++) {
        const glow = halfGlow(x, dist, width, gridFreq, lineWidth, gridScroll, depthC);
        const r = bg[0] + (neon[0] - bg[0]) * glow;
        const g = bg[1] + (neon[1] - bg[1]) * glow;
        const b = bg[2] + (neon[2] - bg[2]) * glow;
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
