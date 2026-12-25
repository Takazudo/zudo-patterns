import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'circleDensity',
    label: 'Circle Density',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'poleOffset',
    label: 'Projection Pole Offset',
    min: -0.7,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'projectionStrength',
    label: 'Projection Strength',
    min: 0.1,
    max: 1.3,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Projected Line Width',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.4,
  },
  granularityParam({ label: 'Circle Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

export interface StereographicPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Exact inverse stereographic projection from the plane to the unit sphere. */
export function inverseStereographicPoint(
  planeX: number,
  planeY: number,
  projectionStrength: number,
): StereographicPoint {
  const scale = 0.42 + Math.max(0.1, projectionStrength) * 1.72;
  const x = planeX * scale;
  const y = planeY * scale;
  const radiusSquared = x * x + y * y;
  const denominator = 1 + radiusSquared;
  return {
    x: (2 * x) / denominator,
    y: (2 * y) / denominator,
    z: (1 - radiusSquared) / denominator,
  };
}

interface FamilySample {
  readonly first: number;
  readonly second: number;
}

function sampleCircleFamilies(
  pixelX: number,
  pixelY: number,
  width: number,
  height: number,
  poleOffset: number,
  projectionStrength: number,
): FamilySample {
  const minDim = Math.max(1, Math.min(width, height));
  const poleX = width * 0.5 + poleOffset * minDim * 0.58;
  const poleY = height * 0.5 - poleOffset * minDim * 0.34;
  const planeX = (pixelX - poleX) / (minDim * 0.5);
  const planeY = (pixelY - poleY) / (minDim * 0.5);
  const sphere = inverseStereographicPoint(planeX, planeY, projectionStrength);

  // Each scalar is a sphere-plane equation. Parallel level planes cut the
  // sphere in coherent circles, and stereographic projection maps every one
  // of those circles to a circle (or its line limit) on the canvas.
  const first = sphere.x * 0.735 + sphere.y * 0.105 + sphere.z * 0.67;
  const second = sphere.x * -0.175 + sphere.y * 0.782 + sphere.z * 0.598;
  return { first, second };
}

interface LineSample {
  readonly coverage: number;
  readonly level: number;
}

function resolveLineSample(
  value: number,
  valueX: number,
  valueY: number,
  density: number,
  lineWidth: number,
): LineSample {
  const phase = (value + 1) * 0.5 * density;
  const phaseX = (valueX + 1) * 0.5 * density;
  const phaseY = (valueY + 1) * 0.5 * density;
  const level = Math.round(phase);
  const distance = Math.abs(phase - level);
  // Convert the requested pixel width into family-coordinate width using the
  // local Jacobian. This keeps projected circles crisp while their spacing
  // genuinely crowds near the finite pole.
  const derivative = Math.max(0.002, Math.abs(phaseX - phase), Math.abs(phaseY - phase));
  const inner = derivative * lineWidth * 0.18;
  const outer = derivative * lineWidth * 0.72 + 0.012;
  return { coverage: 1 - smoothstep(inner, outer, distance), level };
}

/**
 * Stereographic Circle Net — two fixed families of parallel planes cut one
 * sphere. Their circle intersections are sampled through one shared inverse
 * stereographic projection, preserving incidence at crossings while the local
 * projection Jacobian crowds both families toward the offset pole.
 */
// scheme-mode: cyclic — projected circle levels advance through the foreground cycle
export const stereographicCircleNet: PatternGenerator = {
  name: 'stereographic-circle-net',
  schemeMode: 'cyclic',
  displayName: 'Stereographic Circle Net',
  description:
    'Two coherent sphere-plane circle families pass through one stereographic projection, preserving shared crossings while their spacing crowds toward an offset pole.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const circleDensity = getParam(options, paramDefs, 'circleDensity');
    const poleOffset = getParam(options, paramDefs, 'poleOffset');
    const projectionStrength = getParam(options, paramDefs, 'projectionStrength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const density = Math.max(2, circleDensity * granularity);
    const foreground = fgColors.slice(0, 7).map((color) => hexToRgb(color) as Rgb);
    while (foreground.length < 7) {
      foreground.push(
        foreground[foreground.length % Math.max(1, foreground.length)] ?? [128, 128, 128],
      );
    }
    const colors = [hexToRgb(bg) as Rgb, ...foreground];

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      const logicalY = y - offsetY;
      for (let x = 0; x < width; x++) {
        const logicalX = x - offsetX;
        const center = sampleCircleFamilies(
          logicalX + 0.5,
          logicalY + 0.5,
          logicalWidth,
          logicalHeight,
          poleOffset,
          projectionStrength,
        );
        const stepX = sampleCircleFamilies(
          logicalX + 1.5,
          logicalY + 0.5,
          logicalWidth,
          logicalHeight,
          poleOffset,
          projectionStrength,
        );
        const stepY = sampleCircleFamilies(
          logicalX + 0.5,
          logicalY + 1.5,
          logicalWidth,
          logicalHeight,
          poleOffset,
          projectionStrength,
        );
        const first = resolveLineSample(
          center.first,
          stepX.first,
          stepY.first,
          density,
          lineWidth,
        );
        const second = resolveLineSample(
          center.second,
          stepX.second,
          stepY.second,
          density,
          lineWidth,
        );

        let bucket = 0;
        if (first.coverage > 0.18 || second.coverage > 0.18) {
          if (first.coverage > 0.38 && second.coverage > 0.38) {
            bucket = 7;
          } else if (first.coverage >= second.coverage) {
            bucket = 1 + positiveModulo(first.level, 7);
          } else {
            bucket = 1 + positiveModulo(second.level + 3, 7);
          }
        }

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
