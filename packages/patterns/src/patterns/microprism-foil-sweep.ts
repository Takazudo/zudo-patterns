import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'microprism-foil-sweep';
const TWO_PI = Math.PI * 2;
const SQRT_THREE_OVER_TWO = Math.sqrt(3) * 0.5;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'prismScale',
    label: 'Prism Scale',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'facetDepth',
    label: 'Facet Depth',
    min: 0.25,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'highlightWidth',
    label: 'Facet Highlight Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'lightPhase',
    label: 'Sweeping Light Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Microprism Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  lightPhase: {
    paramKey: 'lightPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A bipolar sawtooth spans twice its depth. PI therefore traces one full
    // 2*PI azimuth per loop; TWO_PI would silently make two revolutions and
    // repeat the quarter- and three-quarter-loop views.
    depths: [Math.PI],
  },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function shadeRgb(color: Rgb, shade: number): Rgb {
  if (shade <= 1) {
    return [color[0] * shade, color[1] * shade, color[2] * shade];
  }
  const lift = clamp01(shade - 1);
  return [
    color[0] + (255 - color[0]) * lift,
    color[1] + (255 - color[1]) * lift,
    color[2] + (255 - color[2]) * lift,
  ];
}

interface PrismPoint {
  cellU: number;
  cellV: number;
  down: number;
  weights: [number, number, number];
}

/** Resolve an equilateral triangular tiling through its 60-degree basis. */
function resolvePrismPoint(x: number, y: number, pitch: number): PrismPoint {
  const v = y / (pitch * SQRT_THREE_OVER_TWO);
  const u = x / pitch - v * 0.5;
  const cellU = Math.floor(u);
  const cellV = Math.floor(v);
  const fu = u - cellU;
  const fv = v - cellV;
  if (fu + fv <= 1) {
    return { cellU, cellV, down: 0, weights: [1 - fu - fv, fu, fv] };
  }
  return { cellU, cellV, down: 1, weights: [fu + fv - 1, 1 - fv, 1 - fu] };
}

function resolveFacet(weights: readonly number[]): number {
  if (weights[1] > weights[0] && weights[1] >= weights[2]) return 1;
  if (weights[2] > weights[0] && weights[2] > weights[1]) return 2;
  return 0;
}

/**
 * Microprism Foil Sweep — an equilateral lattice whose triangles are divided
 * into three planar facets. Facet normals, rather than a noise sparkle mask,
 * decide when each face flashes under the rotating sweep vector. A small,
 * ordered orientation class staggers neighboring prisms into individual glints.
 */
// scheme-mode: cyclic — neighboring prism facets advance through the shuffled foreground cycle
export const microprismFoilSweep: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Microprism Foil Sweep',
  description:
    'Triangular three-facet microprisms flash individually from their ordered facet normals as one coherent light vector sweeps across the foil.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./microprism-foil-sweep.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const prismScale = getParam(options, paramDefs, 'prismScale');
      const minDim = Math.max(1, Math.min(options.width, options.height));
      return {
        u_prismPitch: Math.max(1, minDim / (prismScale * granularity)),
        u_facetDepth: getParam(options, paramDefs, 'facetDepth'),
        u_highlightWidth: getParam(options, paramDefs, 'highlightWidth'),
        u_lightPhase: getParam(options, paramDefs, 'lightPhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const prismScale = getParam(options, paramDefs, 'prismScale');
    const facetDepth = getParam(options, paramDefs, 'facetDepth');
    const highlightWidth = getParam(options, paramDefs, 'highlightWidth');
    const lightPhase = positiveModulo(getParam(options, paramDefs, 'lightPhase'), TWO_PI);
    const minDim = Math.max(1, Math.min(width, height));
    const pitch = Math.max(1, minDim / (prismScale * granularity));
    const bgRgb = hexToRgb(bg) as Rgb;
    const cx = width * 0.5;
    const cy = height * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const point = resolvePrismPoint(x + 0.5 - cx, y + 0.5 - cy, pitch);
        const [w0, w1, w2] = point.weights;
        const facet = resolveFacet(point.weights);

        // Neighboring cells use a small ordered rotation class. This makes the
        // coherent sweep visit individual prisms without a random sparkle mask.
        const orientationClass = positiveModulo(
          point.cellU * 2 + point.cellV * 3 + point.down * 5,
          9,
        );
        const orientationOffset = (orientationClass - 4) * (Math.PI / 36);
        const facetAngle = facet * (TWO_PI / 3) + point.down * (Math.PI / 3) + orientationOffset;
        // The sweep rotates at a fixed grazing elevation rather than exactly
        // in the foil plane. Real embossed films also carry a small ordered
        // blaze tilt between the two triangle orientations. Keeping that
        // deterministic z-normal component prevents opposite azimuths from
        // becoming a simple global facet permutation while retaining one
        // coherent light vector across the whole sheet.
        const facetElevation = 0.7 + (orientationClass - 4) * 0.035 + point.down * 0.08;
        const normalDotLight = Math.cos(facetAngle - lightPhase) * 0.88 + facetElevation * 0.12;
        const alignment = 0.5 + 0.5 * normalDotLight;
        const flash = smoothstep(1 - highlightWidth, 1, alignment);
        const diffuse = 0.52 + 0.34 * facetDepth * Math.max(0, normalDotLight);
        const shade = diffuse + flash * (0.5 + facetDepth * 0.42);

        const paletteIndex = positiveModulo(
          point.cellU + point.cellV * 2 + facet + point.down * 2,
          7,
        );
        let color = shadeRgb(fg[paletteIndex], shade);

        // Triangle boundaries and the three radial facet seams reveal the
        // physical microprism structure even between specular flashes.
        const edgeDistance = Math.min(w0, w1, w2);
        const seamDistance = Math.min(Math.abs(w0 - w1), Math.abs(w1 - w2), Math.abs(w2 - w0));
        const triangleInterior = smoothstep(0.012, 0.055, edgeDistance);
        const facetInterior = smoothstep(0.012, 0.045, seamDistance);
        color = mixRgb(bgRgb, color, triangleInterior);
        color = shadeRgb(color, 0.72 + facetInterior * 0.28);

        const index = (y * width + x) * 4;
        data[index] = Math.round(color[0]);
        data[index + 1] = Math.round(color[1]);
        data[index + 2] = Math.round(color[2]);
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
