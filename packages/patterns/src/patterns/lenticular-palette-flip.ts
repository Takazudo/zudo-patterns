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
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'lenticular-palette-flip';
const PI = Math.PI;
const TWO_PI = PI * 2;
const CARRIER_LIMIT = TWO_PI;
const CARRIER_WARP = 1.55;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lensPitch',
    label: 'Lens Pitch',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'ridgeStrength',
    label: 'Cylindrical Ridge Strength',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    type: 'slider',
    key: 'fieldAngle',
    label: 'Lens Field Angle',
    min: 0,
    max: 180,
    step: 1,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'viewPhase',
    label: 'View Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Lens Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  viewPhase: {
    paramKey: 'viewPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/** Maps the signed carrier to a seam-safe view without offset-center mirrors. */
export function resolveLenticularViewResponse(viewPhase: number): number {
  const carrierAngle = TWO_PI * positiveFraction(viewPhase / (2 * CARRIER_LIMIT));
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return Math.sin(warpedAngle);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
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

function resolveLensColor(
  x: number,
  y: number,
  width: number,
  height: number,
  pitch: number,
  ridgeStrength: number,
  fieldAngle: number,
  viewPhase: number,
  colors: readonly Rgb[],
): Rgb {
  const theta = (fieldAngle * PI) / 180;
  const normalX = Math.cos(theta);
  const normalY = Math.sin(theta);
  const tangentX = -normalY;
  const tangentY = normalX;
  const px = x + 0.5 - width * 0.5;
  const py = y + 0.5 - height * 0.5;
  const across = px * normalX + py * normalY;
  const along = px * tangentX + py * tangentY;

  const lensCoordinate = across / pitch;
  const local = lensCoordinate - Math.floor(lensCoordinate) - 0.5;
  const cylinderNormal = Math.sin(local * PI);

  // The anchored carrier warp preserves signed parallax without the finite
  // plateau caused by clamping the former composite response.
  const view = resolveLenticularViewResponse(viewPhase);
  const viewBias = view * (0.72 + ridgeStrength * 1.48);
  const showFieldA = cylinderNormal + viewBias >= 0;

  // Refraction changes which location in the two printed fields a ridge sees.
  // The two fields use different diagonal cell bases, so a flip changes a
  // structured palette image rather than crossfading or translating stripes.
  const refracted = across + (view * 0.86 - cylinderNormal * 0.38) * pitch * ridgeStrength;
  const fieldSize = pitch * 4;
  const aX = Math.floor((refracted + along * 0.28) / fieldSize);
  const aY = Math.floor((along - refracted * 0.15) / (fieldSize * 1.1));
  const bX = Math.floor((refracted - along * 0.32) / fieldSize);
  const bY = Math.floor((along + refracted * 0.18) / (fieldSize * 0.82));
  const indexA = 1 + positiveModulo(aX + aY * 2, 7);
  const indexB = 1 + positiveModulo(4 + bX * 2 - bY, 7);
  const base = colors[showFieldA ? indexA : indexB];

  // Fixed cylindrical relief remains visible while the underlying field flips.
  const edge = Math.min(1, Math.abs(local) * 2);
  const specularPosition = (local + 0.22 - view * 0.06) / 0.13;
  const specular = Math.exp(-(specularPosition * specularPosition));
  const shade = 1 - ridgeStrength * edge * 0.33 + ridgeStrength * specular * 0.34;
  return shadeRgb(base, shade);
}

/**
 * Lenticular Palette Flip — fixed cylindrical ridges alternately reveal two
 * differently structured palette fields as the view direction oscillates.
 * The ridge profile never translates; only its refracted field selection and
 * highlight respond to viewPhase.
 */
// scheme-mode: indexed — both hidden fields address declared palette slots directly
export const lenticularPaletteFlip: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Lenticular Palette Flip',
  description:
    'Cylindrical lens strips alternately reveal two structured palette fields as the viewing direction oscillates, with fixed ridge relief throughout the flip.',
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
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lenticular-palette-flip.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lensPitch = getParam(options, paramDefs, 'lensPitch');
      const minDim = Math.max(1, Math.min(options.width, options.height));
      return {
        u_lensPitch: Math.max(1, minDim / (lensPitch * granularity)),
        u_ridgeStrength: getParam(options, paramDefs, 'ridgeStrength'),
        u_fieldAngle: getParam(options, paramDefs, 'fieldAngle'),
        u_viewPhase: getParam(options, paramDefs, 'viewPhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const granularity = getParam(options, paramDefs, 'granularity');
    const lensPitch = getParam(options, paramDefs, 'lensPitch');
    const ridgeStrength = getParam(options, paramDefs, 'ridgeStrength');
    const fieldAngle = getParam(options, paramDefs, 'fieldAngle');
    const viewPhase = getParam(options, paramDefs, 'viewPhase');
    const minDim = Math.max(1, Math.min(width, height));
    const pitch = Math.max(1, minDim / (lensPitch * granularity));
    const colors = Array.from(
      { length: 8 },
      (_, index) => hexToRgb(paletteAt(options.colorScheme, index)) as Rgb,
    );

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const color = resolveLensColor(
          x,
          y,
          width,
          height,
          pitch,
          ridgeStrength,
          fieldAngle,
          viewPhase,
          colors,
        );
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
