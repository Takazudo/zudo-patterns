/**
 * retro-road.ts — synthwave perspective road with dashed stripes (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640.
 *
 * A perspective road: a dark band narrowing to a mid-height horizon, with neon
 * edge lines and a dashed center stripe. Depth uses the 1/(horizon-y)
 * projection; the road half-width is proportional to perspective scale so the
 * band fans out toward the viewer. The center dashes scroll forward via the
 * modulatable `roadScroll` phase. The shader contains NO time math — roadScroll
 * is host-resolved per frame.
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

const PATTERN_NAME = 'retro-road';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'roadScroll',
    label: 'Road Scroll',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // Dash duty cycle: fraction of each dash period that is lit.
  {
    type: 'slider',
    key: 'dashDuty',
    label: 'Dash Duty',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Promoted hardcoded constants; defaults reproduce the old values exactly.
  // These twins do not call randomizeDefaults → 0 PRNG draws.
  //
  // Base dash frequency along the road (dashes per world unit). Folded with
  // granularity into the dash scale (u_dashFreq = dashFreq * granularity).
  // Default 6 ≡ old BASE_DASH_FREQ.
  {
    type: 'slider',
    key: 'dashFreq',
    label: 'Dash Frequency',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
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
  // Road half-width in world-X units (constant in world space → perspective fan).
  // Default 0.32 ≡ old ROAD_HALF.
  {
    type: 'slider',
    key: 'roadHalf',
    label: 'Road Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Edge line half-width in world-X units. Default 0.05 ≡ old EDGE_HALF.
  {
    type: 'slider',
    key: 'edgeHalf',
    label: 'Edge Line Width',
    min: 0.01,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.05,
  },
  // Center stripe half-width in world-X units. Default 0.04 ≡ old CENTER_HALF.
  {
    type: 'slider',
    key: 'centerHalf',
    label: 'Center Stripe Width',
    min: 0.01,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.04,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  roadScroll: {
    paramKey: 'roadScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full dash period per loop
  },
};

const fr = Math.fround;

function smoothstep(edge0: number, edge1: number, x: number): number {
  let t = fr((x - edge0) / (edge1 - edge0));
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return fr(t * t * fr(3 - fr(2 * t)));
}

/** Fractional part matching GLSL fract(). */
function fract(v: number): number {
  return fr(v - Math.floor(v));
}

/**
 * Road glow at pixel (x, y). Returns 0 above the horizon. Combines edge lines,
 * center dashes, and a faint road-surface tint into a single glow scalar.
 */
function roadGlow(
  x: number,
  y: number,
  width: number,
  horizonY: number,
  dashFreq: number,
  duty: number,
  scroll: number,
  depthC: number,
  roadHalf: number,
  edgeHalf: number,
  centerHalf: number,
): number {
  if (y <= horizonY) return 0;
  const centerX = fr(width * 0.5);
  const depth = fr(depthC / fr((y - horizonY) / width));
  const worldX = fr(fr(x - centerX) / width * depth);
  const ax = Math.abs(worldX);

  // Outside the road band → no glow.
  if (ax > fr(roadHalf + edgeHalf)) return 0;

  // Edge lines at ±roadHalf.
  const edge = smoothstep(edgeHalf, 0, Math.abs(ax - roadHalf));

  // Center dashed stripe at worldX≈0.
  const onCenter = smoothstep(centerHalf, 0, ax);
  const along = fr(fr(depth * dashFreq) + scroll);
  const dash = fract(along) < duty ? 1 : 0;
  const center = fr(onCenter * dash);

  let glow = Math.max(edge, center);
  // Fog fade toward the horizon.
  const fog = smoothstep(0, 1.2, fr(1.0 / fr(1.0 + depth * 0.6)));
  return fr(glow * fog);
}

// scheme-mode: indexed — neon road markings over a dark background
export const retroRoad: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Road',
  description: 'Synthwave perspective road with dashed center stripes and edge lines',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few divides + smoothsteps + fract per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-road.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dashDuty = getParam(options, paramDefs, 'dashDuty');
      const roadScroll = getParam(options, paramDefs, 'roadScroll');
      const dashFreq = getParam(options, paramDefs, 'dashFreq');
      const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
      const depthC = getParam(options, paramDefs, 'depthC');
      const roadHalf = getParam(options, paramDefs, 'roadHalf');
      const edgeHalf = getParam(options, paramDefs, 'edgeHalf');
      const centerHalf = getParam(options, paramDefs, 'centerHalf');
      return {
        u_dashFreq: dashFreq * granularity, // dashFreq + granularity folded here
        u_dashDuty: dashDuty,
        u_roadScroll: roadScroll,
        u_horizonFrac: horizonFrac,
        u_depthC: depthC,
        u_roadHalf: roadHalf,
        u_edgeHalf: edgeHalf,
        u_centerHalf: centerHalf,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const dashFreqParam = getParam(options, paramDefs, 'dashFreq');
    const dashFreq = dashFreqParam * granularity;
    const dashDuty = getParam(options, paramDefs, 'dashDuty');
    const roadScroll = getParam(options, paramDefs, 'roadScroll');
    const horizonFrac = getParam(options, paramDefs, 'horizonFrac');
    const depthC = getParam(options, paramDefs, 'depthC');
    const roadHalf = getParam(options, paramDefs, 'roadHalf');
    const edgeHalf = getParam(options, paramDefs, 'edgeHalf');
    const centerHalf = getParam(options, paramDefs, 'centerHalf');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const neon = hexToRgb(paletteAt(colorScheme, 4));

    const horizonY = Math.round(height * horizonFrac);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const glow = roadGlow(
          x, y, width, horizonY, dashFreq, dashDuty, roadScroll,
          depthC, roadHalf, edgeHalf, centerHalf,
        );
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
