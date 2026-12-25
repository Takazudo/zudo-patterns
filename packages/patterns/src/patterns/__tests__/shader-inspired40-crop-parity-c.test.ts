import { createCanvas } from 'canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { createRandom, hexToRgb, type ColorScheme, type PatternGenerator, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import { cephalopodChromatophoreWave } from '../cephalopod-chromatophore-wave.js';
import { contourBasinFillTide } from '../contour-basin-fill-tide.js';
import { flipDotRippleWall } from '../flip-dot-ripple-wall.js';
import { frostThawWindows } from '../frost-thaw-windows.js';
import { lenticularPaletteFlip } from '../lenticular-palette-flip.js';
import { marangoniCellMosaic } from '../marangoni-cell-mosaic.js';
import { microprismFoilSweep } from '../microprism-foil-sweep.js';
import { nacreGrowthTerraces } from '../nacre-growth-terraces.js';
import { nematicDirectorDefectDrift } from '../nematic-director-defect-drift.js';
import { quaternionJuliaSlice } from '../quaternion-julia-slice.js';
import { rayleighBenardCellMap } from '../rayleigh-benard-cell-map.js';
import { retroreflectiveBeadSheet } from '../retroreflective-bead-sheet.js';
import { subpixelMoireScreen } from '../subpixel-moire-screen.js';
import { venetianSlatDepthWave } from '../venetian-slat-depth-wave.js';

afterEach(async () => {
  // Yield a macrotask between evidence-heavy cases so Vitest's worker RPC can flush updates.
  await new Promise<void>((resolve) => setImmediate(resolve));
});

const DIRECT_SIZE = 400;
const OVERSAMPLE_SCALE = 3;
const OVERSAMPLED_SIZE = DIRECT_SIZE * OVERSAMPLE_SCALE;
const CROP_OFFSET = (OVERSAMPLED_SIZE - DIRECT_SIZE) / 2;
const GRANULARITIES = [0.2, 1, 2, 5] as const;
const SEED = 0x4987;

// Exact second-state descriptors from the final audit catalog. Granularity is
// intentionally overwritten by the focused covariance matrix below.
const FROZEN_NONDEFAULTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'nacre-growth-terraces': {
    terraceCount: 26,
    waviness: 0.45,
    edgeWidth: 0.22,
    iridescence: 0.4,
    granularity: 1.45,
  },
  'retroreflective-bead-sheet': {
    beadScale: 0.85,
    hotspotOffset: 0.15,
    packingJitter: 0.1,
    rimWidth: 0.24,
    granularity: 1.45,
  },
  'lenticular-palette-flip': {
    lensPitch: 23,
    ridgeStrength: 0.4,
    fieldAngle: 135,
    viewPhase: 1.5708146928,
    granularity: 1.45,
  },
  'microprism-foil-sweep': {
    prismScale: 29,
    facetDepth: 0.5,
    highlightWidth: 0.24,
    lightPhase: 1.5708,
    granularity: 1.45,
  },
  'frost-thaw-windows': {
    branchDensity: 0.55,
    windowScale: 0.45,
    edgeFeather: 0.12,
    thawPhase: 1.5708,
    granularity: 1.45,
  },
  'rayleigh-benard-cell-map': {
    cellScale: 11,
    rollBias: 0,
    boundaryWidth: 0.25,
    relief: 0.25,
    granularity: 1.45,
  },
  'marangoni-cell-mosaic': {
    cellScale: 15,
    centerHeat: 0.25,
    rimStrength: 0.25,
    circulation: 0.3,
    granularity: 1.45,
  },
  'contour-basin-fill-tide': {
    basinScale: 9.5,
    contourLevels: 19,
    tideRange: 0.25,
    tidePhase: 1.5708146928,
    granularity: 1.45,
  },
  'subpixel-moire-screen': {
    tripletPitch: 19,
    apertureAngle: -22,
    apertureWidth: 0.64,
    fringeStrength: 0.25,
    granularity: 1.45,
  },
  'flip-dot-ripple-wall': {
    dotPitch: 27,
    hingeDepth: 0.4,
    waveWidth: 0.36,
    flipPhase: 1.5708,
    granularity: 1.45,
  },
  'venetian-slat-depth-wave': {
    slatHeight: 37,
    depth: 0.45,
    backShade: 0.35,
    tiltPhase: 1.5708146928,
    granularity: 1.45,
  },
  'quaternion-julia-slice': {
    iterationLimit: 44,
    sliceW: -0.4,
    bailout: 6.5,
    contourBands: 14,
    granularity: 1.45,
  },
  'cephalopod-chromatophore-wave': {
    cellScale: 21,
    waveLength: 1.1,
    expansionRange: 0.25,
    camouflagePhase: 1.5708,
    granularity: 1.45,
  },
  'nematic-director-defect-drift': {
    directorSpacing: 18,
    defectSeparation: 0.59,
    coreRadius: 0.125,
    defectPhase: 1.5708,
    granularity: 1.45,
  },
};

const PARAM_STATES = ['default', 'frozen-nondefault'] as const;
type ParamState = typeof PARAM_STATES[number];

const COLOR_SCHEME: ColorScheme = {
  id: 'shader-inspired40-crop-parity-c',
  name: 'Shader Inspired 40 Crop Parity C',
  palette: [
    '#0b132b',
    '#f25f5c',
    '#ffe066',
    '#70c1b3',
    '#247ba0',
    '#c77dff',
    '#f4978e',
    '#99d98c',
  ],
};

const PATTERNS = [
  nacreGrowthTerraces,
  retroreflectiveBeadSheet,
  lenticularPaletteFlip,
  microprismFoilSweep,
  frostThawWindows,
  rayleighBenardCellMap,
  marangoniCellMosaic,
  contourBasinFillTide,
  subpixelMoireScreen,
  flipDotRippleWall,
  venetianSlatDepthWave,
  quaternionJuliaSlice,
  cephalopodChromatophoreWave,
  nematicDirectorDefectDrift,
] as const;

const IMAGE_FIELD_PATTERNS = new Set<PatternGenerator>([
  nacreGrowthTerraces,
  lenticularPaletteFlip,
  microprismFoilSweep,
  frostThawWindows,
  rayleighBenardCellMap,
  marangoniCellMosaic,
  contourBasinFillTide,
  subpixelMoireScreen,
  flipDotRippleWall,
  quaternionJuliaSlice,
  cephalopodChromatophoreWave,
  nematicDirectorDefectDrift,
]);

interface PixelTolerance {
  readonly maxPixels: number;
  readonly maxChannelDelta: number;
}

// Cairo resolves a few retroreflective radial-gradient and antialiased arc
// samples differently when the same ~1e-13-translated geometry lives on a
// 400px surface versus inside a 1200px surface. The measured maximum is 43 of
// 160,000 pixels and 22 channel levels. Keep a narrow margin here, then prove
// below that no coarse shape or nearest-palette identity changes and that the
// submitted command stream remains covariant to 1e-9. Venetian stays exact.
const VECTOR_RASTER_TOLERANCE: Readonly<
  Record<string, Readonly<Record<ParamState, PixelTolerance>>>
> = {
  'retroreflective-bead-sheet': {
    default: { maxPixels: 64, maxChannelDelta: 24 },
    'frozen-nondefault': { maxPixels: 48, maxChannelDelta: 8 },
  },
  'venetian-slat-depth-wave': {
    default: { maxPixels: 0, maxChannelDelta: 0 },
    'frozen-nondefault': { maxPixels: 0, maxChannelDelta: 0 },
  },
};

const PALETTE_RGB = COLOR_SCHEME.palette.map((color) => hexToRgb(color));
const BACKGROUND_RGB = PALETTE_RGB[0];

function nearestPaletteBucket(data: Uint8ClampedArray, offset: number): number {
  let bestBucket = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  let secondBestDistance = Number.POSITIVE_INFINITY;
  PALETTE_RGB.forEach((color, bucket) => {
    const red = data[offset] - color[0];
    const green = data[offset + 1] - color[1];
    const blue = data[offset + 2] - color[2];
    const distance = red * red + green * green + blue * blue;
    if (distance < bestDistance) {
      secondBestDistance = bestDistance;
      bestDistance = distance;
      bestBucket = bucket;
    } else if (distance < secondBestDistance) {
      secondBestDistance = distance;
    }
  });
  // Blended radial-gradient samples can sit almost exactly between two
  // declared colors. Treat a sub-16-level squared-distance margin as an
  // intentionally unclassified transition rather than inventing a bucket ID.
  return secondBestDistance - bestDistance < 16 * 16 ? -1 : bestBucket;
}

function foregroundStrength(data: Uint8ClampedArray, offset: number): number {
  return Math.max(
    Math.abs(data[offset] - BACKGROUND_RGB[0]),
    Math.abs(data[offset + 1] - BACKGROUND_RGB[1]),
    Math.abs(data[offset + 2] - BACKGROUND_RGB[2]),
  );
}

function hasCoarseTopologyChange(
  direct: Uint8ClampedArray,
  crop: Uint8ClampedArray,
  offset: number,
): boolean {
  const directStrength = foregroundStrength(direct, offset);
  const cropStrength = foregroundStrength(crop, offset);
  // Require the sample to cross the whole 16..48 transition band. Small
  // coverage quantization within that band is not a bead/background change.
  return (directStrength <= 16 && cropStrength >= 48)
    || (cropStrength <= 16 && directStrength >= 48);
}

function renderParams(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
): Record<string, number> {
  const defaults = Object.fromEntries(
    (pattern.paramDefs ?? []).map((definition) => [
      definition.key,
      definition.key === 'granularity' ? granularity : definition.defaultValue,
    ]),
  );
  if (state === 'default') return defaults;
  const frozen = FROZEN_NONDEFAULTS[pattern.name];
  if (frozen == null) throw new Error(`Missing frozen nondefault for ${pattern.name}`);
  return { ...defaults, ...frozen, granularity };
}

function renderOptions(
  pattern: PatternGenerator,
  size: number,
  granularity: number,
  state: ParamState,
  compensated: boolean,
): PatternOptions {
  const options: PatternOptions = {
    width: size,
    height: size,
    rand: createRandom(SEED),
    colorScheme: COLOR_SCHEME,
    params: renderParams(pattern, granularity, state),
  };
  return compensated
    ? withOversampleCompensation(
        options,
        pattern.paramDefs ?? [],
        pattern.name,
        OVERSAMPLE_SCALE,
      )
    : options;
}

function renderCrop(
  pattern: PatternGenerator,
  granularity: number,
  state: ParamState,
  compensated: boolean,
): Uint8ClampedArray {
  const size = compensated ? OVERSAMPLED_SIZE : DIRECT_SIZE;
  const canvas = createCanvas(size, size);
  const context = canvas.getContext('2d');
  try {
    pattern.generate(
      context as unknown as CanvasRenderingContext2D,
      renderOptions(pattern, size, granularity, state, compensated),
    );
    const offset = compensated ? CROP_OFFSET : 0;
    return context.getImageData(offset, offset, DIRECT_SIZE, DIRECT_SIZE).data;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

interface PixelMismatch {
  readonly count: number;
  readonly firstX: number;
  readonly firstY: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxChannelDelta: number;
  readonly maxInset: number;
  readonly interiorCount: number;
  readonly coarseTopologyChanges: number;
  readonly paletteBucketChanges: number;
  readonly firstTopologyChange: string;
  readonly firstBucketChange: string;
}

function pixelMismatch(
  direct: Uint8ClampedArray,
  crop: Uint8ClampedArray,
): PixelMismatch {
  let count = 0;
  let firstX = -1;
  let firstY = -1;
  let minX = DIRECT_SIZE;
  let minY = DIRECT_SIZE;
  let maxX = -1;
  let maxY = -1;
  let maxChannelDelta = 0;
  let maxInset = -1;
  let interiorCount = 0;
  let coarseTopologyChanges = 0;
  let paletteBucketChanges = 0;
  let firstTopologyChange = '';
  let firstBucketChange = '';

  for (let offset = 0; offset < direct.length; offset += 4) {
    let different = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(direct[offset + channel] - crop[offset + channel]);
      different ||= delta !== 0;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
    }
    if (!different) continue;

    const pixel = offset / 4;
    const x = pixel % DIRECT_SIZE;
    const y = Math.floor(pixel / DIRECT_SIZE);
    if (count === 0) {
      firstX = x;
      firstY = y;
    }
    count++;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    const inset = Math.min(x, y, DIRECT_SIZE - 1 - x, DIRECT_SIZE - 1 - y);
    if (inset > 0) interiorCount++;
    maxInset = Math.max(maxInset, inset);
    if (hasCoarseTopologyChange(direct, crop, offset)) {
      coarseTopologyChanges++;
      if (firstTopologyChange === '') {
        firstTopologyChange = `${x},${y} ${Array.from(direct.slice(offset, offset + 4)).join('/')}->${Array.from(crop.slice(offset, offset + 4)).join('/')}`;
      }
    }
    const directBucket = nearestPaletteBucket(direct, offset);
    const cropBucket = nearestPaletteBucket(crop, offset);
    if (directBucket >= 0 && cropBucket >= 0 && directBucket !== cropBucket) {
      paletteBucketChanges++;
      if (firstBucketChange === '') {
        firstBucketChange = `${x},${y} ${directBucket}->${cropBucket} ${Array.from(direct.slice(offset, offset + 4)).join('/')}->${Array.from(crop.slice(offset, offset + 4)).join('/')}`;
      }
    }
  }

  return {
    count,
    firstX,
    firstY,
    minX,
    minY,
    maxX,
    maxY,
    maxChannelDelta,
    maxInset,
    interiorCount,
    coarseTopologyChanges,
    paletteBucketChanges,
    firstTopologyChange,
    firstBucketChange,
  };
}

describe('Shader-Inspired 40 centered-crop covariance, Batch C (#4987)', () => {
  for (const pattern of PATTERNS) {
    for (const state of PARAM_STATES) {
      it.each(GRANULARITIES)(
        `${pattern.name} preserves its ${state} centered crop at g=%s`,
        (granularity) => {
          const direct = renderCrop(pattern, granularity, state, false);
          const crop = renderCrop(pattern, granularity, state, true);
          const mismatch = pixelMismatch(direct, crop);
          const tolerance = IMAGE_FIELD_PATTERNS.has(pattern)
            ? { maxPixels: 0, maxChannelDelta: 0 }
            : VECTOR_RASTER_TOLERANCE[pattern.name][state];
          const label = `${pattern.name} ${state} g=${granularity}: ${mismatch.count} pixels (${mismatch.interiorCount} interior, inset<=${mismatch.maxInset}), first=${mismatch.firstX},${mismatch.firstY}, bounds=${mismatch.minX},${mismatch.minY}-${mismatch.maxX},${mismatch.maxY}, delta<=${mismatch.maxChannelDelta}, topology=${mismatch.coarseTopologyChanges}[${mismatch.firstTopologyChange}], buckets=${mismatch.paletteBucketChanges}[${mismatch.firstBucketChange}]`;

          expect(mismatch.count, label).toBeLessThanOrEqual(tolerance.maxPixels);
          expect(mismatch.maxChannelDelta, label)
            .toBeLessThanOrEqual(tolerance.maxChannelDelta);
          expect(mismatch.coarseTopologyChanges, label).toBe(0);
          expect(mismatch.paletteBucketChanges, label).toBe(0);
        },
        60_000,
      );
    }
  }
});

const LANDMARK_INSET = 48;
const LANDMARK_MAX = DIRECT_SIZE - LANDMARK_INSET;
const LANDMARK_PRECISION = 1e9;

function roundedLandmark(value: number): number {
  return Math.round(value * LANDMARK_PRECISION) / LANDMARK_PRECISION;
}

interface ColorStopLandmark {
  readonly offset: number;
  readonly color: string;
}

interface RetroreflectiveLandmarks {
  readonly arcs: readonly (readonly number[])[];
  readonly draws: readonly {
    readonly kind: 'fill' | 'stroke';
    readonly geometry: readonly number[];
    readonly style: string;
    readonly lineWidth: number;
  }[];
  readonly gradients: readonly {
    readonly geometry: readonly number[];
    readonly stops: readonly ColorStopLandmark[];
  }[];
}

function captureRetroreflectiveLandmarks(
  size: number,
  granularity: number,
  state: ParamState,
  compensated: boolean,
): RetroreflectiveLandmarks {
  const canvas = createCanvas(size, size);
  const context = canvas.getContext('2d');
  const arcs: number[][] = [];
  const draws: Array<{
    kind: 'fill' | 'stroke';
    geometry: number[];
    style: string;
    lineWidth: number;
  }> = [];
  const gradients: Array<{ geometry: number[]; stops: ColorStopLandmark[] }> = [];
  let currentArc: number[] = [];

  const originalArc = context.arc.bind(context);
  context.arc = ((
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void => {
    currentArc = [x, y, radius, startAngle, endAngle, counterclockwise ? 1 : 0];
    arcs.push(currentArc);
    originalArc(x, y, radius, startAngle, endAngle, counterclockwise);
  }) as typeof context.arc;

  const originalFill = context.fill.bind(context);
  context.fill = (() => {
    draws.push({
      kind: 'fill',
      geometry: currentArc,
      style: typeof context.fillStyle === 'string' ? context.fillStyle : 'radial-gradient',
      lineWidth: 0,
    });
    originalFill();
  }) as typeof context.fill;

  const originalStroke = context.stroke.bind(context);
  context.stroke = (() => {
    draws.push({
      kind: 'stroke',
      geometry: currentArc,
      style: String(context.strokeStyle),
      lineWidth: context.lineWidth,
    });
    originalStroke();
  }) as typeof context.stroke;

  const originalCreateRadialGradient = context.createRadialGradient.bind(context);
  context.createRadialGradient = ((
    x0: number,
    y0: number,
    radius0: number,
    x1: number,
    y1: number,
    radius1: number,
  ): CanvasGradient => {
    const gradient = originalCreateRadialGradient(x0, y0, radius0, x1, y1, radius1);
    const landmark = {
      geometry: [x0, y0, radius0, x1, y1, radius1],
      stops: [] as ColorStopLandmark[],
    };
    gradients.push(landmark);
    const originalAddColorStop = gradient.addColorStop.bind(gradient);
    gradient.addColorStop = (offset: number, color: string): void => {
      landmark.stops.push({ offset, color });
      originalAddColorStop(offset, color);
    };
    return gradient;
  }) as typeof context.createRadialGradient;

  try {
    retroreflectiveBeadSheet.generate(
      context as unknown as CanvasRenderingContext2D,
      renderOptions(retroreflectiveBeadSheet, size, granularity, state, compensated),
    );
    const origin = compensated ? CROP_OFFSET : 0;
    return {
      arcs: arcs
        .map(([x, y, ...values]) => [
          x - origin,
          y - origin,
          ...values,
        ])
        .filter(([x, y]) => (
          x >= LANDMARK_INSET
          && x <= LANDMARK_MAX
          && y >= LANDMARK_INSET
          && y <= LANDMARK_MAX
        )),
      draws: draws
        .map(({ kind, geometry: [x, y, ...values], style, lineWidth }) => ({
          kind,
          geometry: [x - origin, y - origin, ...values],
          style,
          lineWidth,
        }))
        .filter(({ geometry }) => (
          geometry[0] >= LANDMARK_INSET
          && geometry[0] <= LANDMARK_MAX
          && geometry[1] >= LANDMARK_INSET
          && geometry[1] <= LANDMARK_MAX
        )),
      gradients: gradients
        .map(({ geometry: [x0, y0, radius0, x1, y1, radius1], stops }) => ({
          geometry: [
            x0 - origin,
            y0 - origin,
            radius0,
            x1 - origin,
            y1 - origin,
            radius1,
          ],
          stops,
        }))
        .filter(({ geometry }) => (
          geometry[3] >= LANDMARK_INSET
          && geometry[3] <= LANDMARK_MAX
          && geometry[4] >= LANDMARK_INSET
          && geometry[4] <= LANDMARK_MAX
        )),
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

interface VenetianRectLandmark {
  readonly centerY: number;
  readonly height: number;
  readonly style: string | {
    readonly geometry: readonly number[];
    readonly stops: readonly ColorStopLandmark[];
  };
}

function captureVenetianLandmarks(
  size: number,
  granularity: number,
  state: ParamState,
  compensated: boolean,
): VenetianRectLandmark[] {
  const canvas = createCanvas(size, size);
  const context = canvas.getContext('2d');
  const gradientLandmarks = new WeakMap<object, {
    geometry: number[];
    stops: ColorStopLandmark[];
  }>();
  const rects: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    style: string | { geometry: number[]; stops: ColorStopLandmark[] };
  }> = [];

  const originalCreateLinearGradient = context.createLinearGradient.bind(context);
  context.createLinearGradient = ((
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): CanvasGradient => {
    const gradient = originalCreateLinearGradient(x0, y0, x1, y1);
    const landmark = {
      geometry: [x0, y0, x1, y1],
      stops: [] as ColorStopLandmark[],
    };
    gradientLandmarks.set(gradient, landmark);
    const originalAddColorStop = gradient.addColorStop.bind(gradient);
    gradient.addColorStop = (offset: number, color: string): void => {
      landmark.stops.push({ offset, color });
      originalAddColorStop(offset, color);
    };
    return gradient;
  }) as typeof context.createLinearGradient;

  const originalFillRect = context.fillRect.bind(context);
  context.fillRect = ((x: number, y: number, width: number, height: number): void => {
    const fillStyle = context.fillStyle;
    const gradient = typeof fillStyle === 'object'
      ? gradientLandmarks.get(fillStyle)
      : undefined;
    rects.push({
      x,
      y,
      width,
      height,
      style: gradient ?? String(fillStyle),
    });
    originalFillRect(x, y, width, height);
  }) as typeof context.fillRect;

  try {
    venetianSlatDepthWave.generate(
      context as unknown as CanvasRenderingContext2D,
      renderOptions(venetianSlatDepthWave, size, granularity, state, compensated),
    );
    const origin = compensated ? CROP_OFFSET : 0;
    return rects
      .filter(({ x, y, width, height }) => !(x === 0 && y === 0 && width === size && height === size))
      .map(({ x, y, width, height, style }) => {
        // Every slat deliberately spans the full backing width. Pin that
        // invariant before canonicalizing it away from the vertical landmark.
        expect(x).toBe(-1);
        expect(width).toBe(size + 2);
        const centerY = y + height * 0.5 - origin;
        return {
          centerY: roundedLandmark(centerY),
          height: roundedLandmark(height),
          style: typeof style === 'string'
            ? style
            : {
                geometry: [
                  roundedLandmark(style.geometry[0]),
                  roundedLandmark(style.geometry[1] - origin),
                  roundedLandmark(style.geometry[2]),
                  roundedLandmark(style.geometry[3] - origin),
                ],
                stops: style.stops,
              },
        };
      })
      .filter(({ centerY }) => centerY >= LANDMARK_INSET && centerY <= LANDMARK_MAX);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

describe('Batch C Canvas-vector logical landmarks (#4987)', () => {
  for (const state of PARAM_STATES) {
    it.each(GRANULARITIES)(
      `retroreflective-bead-sheet keeps ${state} ordered bead IDs and geometry at g=%s`,
      (granularity) => {
        const direct = captureRetroreflectiveLandmarks(
          DIRECT_SIZE,
          granularity,
          state,
          false,
        );
        const crop = captureRetroreflectiveLandmarks(
          OVERSAMPLED_SIZE,
          granularity,
          state,
          true,
        );
        expect(crop.arcs, 'ordered arc count').toHaveLength(direct.arcs.length);
        expect(crop.draws, 'ordered draw count').toHaveLength(direct.draws.length);
        expect(crop.gradients, 'ordered bead/gradient count')
          .toHaveLength(direct.gradients.length);
        let largestCoordinateDelta = 0;
        direct.arcs.forEach((arc, arcIndex) => {
          expect(crop.arcs[arcIndex], `arc ${arcIndex} arity`).toHaveLength(arc.length);
          arc.forEach((value, valueIndex) => {
            largestCoordinateDelta = Math.max(
              largestCoordinateDelta,
              Math.abs(crop.arcs[arcIndex][valueIndex] - value),
            );
          });
        });
        direct.draws.forEach((draw, drawIndex) => {
          const candidate = crop.draws[drawIndex];
          expect(
            { kind: candidate.kind, style: candidate.style },
            `draw ${drawIndex} command/style identity`,
          ).toEqual({ kind: draw.kind, style: draw.style });
          largestCoordinateDelta = Math.max(
            largestCoordinateDelta,
            Math.abs(candidate.lineWidth - draw.lineWidth),
          );
          draw.geometry.forEach((value, valueIndex) => {
            largestCoordinateDelta = Math.max(
              largestCoordinateDelta,
              Math.abs(candidate.geometry[valueIndex] - value),
            );
          });
        });
        direct.gradients.forEach((gradient, gradientIndex) => {
          const candidate = crop.gradients[gradientIndex];
          expect(candidate.stops, `bead ${gradientIndex} palette identity`)
            .toEqual(gradient.stops);
          gradient.geometry.forEach((value, valueIndex) => {
            largestCoordinateDelta = Math.max(
              largestCoordinateDelta,
              Math.abs(candidate.geometry[valueIndex] - value),
            );
          });
        });
        expect(largestCoordinateDelta).toBeLessThanOrEqual(1e-9);
      },
    );

    it.each(GRANULARITIES)(
      `venetian-slat-depth-wave keeps ${state} ordered slat IDs, styles, and geometry at g=%s`,
      (granularity) => {
        const direct = captureVenetianLandmarks(DIRECT_SIZE, granularity, state, false);
        const crop = captureVenetianLandmarks(
          OVERSAMPLED_SIZE,
          granularity,
          state,
          true,
        );
        expect(crop).toEqual(direct);
      },
    );
  }
});

interface GpuUniformContract {
  readonly pattern: PatternGenerator;
  readonly scaled: Readonly<Record<string, number>>;
}

const GPU_UNIFORM_CONTRACTS: readonly GpuUniformContract[] = [
  { pattern: lenticularPaletteFlip, scaled: {} },
  { pattern: microprismFoilSweep, scaled: {} },
  { pattern: frostThawWindows, scaled: { u_cellFrequency: OVERSAMPLE_SCALE } },
  { pattern: contourBasinFillTide, scaled: { u_basinScale: OVERSAMPLE_SCALE } },
  { pattern: flipDotRippleWall, scaled: {} },
  { pattern: venetianSlatDepthWave, scaled: {} },
  {
    pattern: cephalopodChromatophoreWave,
    scaled: { u_cellScale: OVERSAMPLE_SCALE },
  },
  {
    pattern: nematicDirectorDefectDrift,
    scaled: {
      u_defectSeparation: 1 / OVERSAMPLE_SCALE,
      u_coreRadius: 1 / OVERSAMPLE_SCALE,
      u_defectSpatialScale: 1 / OVERSAMPLE_SCALE,
    },
  },
];

function expectScaledUniform(
  direct: number | number[],
  crop: number | number[],
  factor: number,
  label: string,
): void {
  if (Array.isArray(direct)) {
    expect(Array.isArray(crop), label).toBe(true);
    expect(crop, label).toHaveLength(direct.length);
    direct.forEach((value, index) => {
      expect((crop as number[])[index], `${label}[${index}]`)
        .toBeCloseTo(value * factor, 11);
    });
    return;
  }
  expect(Array.isArray(crop), label).toBe(false);
  expect(crop as number, label).toBeCloseTo(direct * factor, 11);
}

describe('Batch C GPU centered logical viewport uniforms (#4987)', () => {
  it.each(GPU_UNIFORM_CONTRACTS)(
    '$pattern.name preserves its 400px topology under the compensated context',
    ({ pattern, scaled }) => {
      const buildUniforms = pattern.gpu?.buildUniforms;
      expect(buildUniforms, `${pattern.name} uniform builder`).toBeTypeOf('function');

      for (const state of PARAM_STATES) {
        for (const granularity of GRANULARITIES) {
          const direct = buildUniforms!(
            renderOptions(pattern, DIRECT_SIZE, granularity, state, false),
          );
          const crop = buildUniforms!(
            renderOptions(pattern, OVERSAMPLED_SIZE, granularity, state, true),
          );
          expect(Object.keys(crop).sort(), `${pattern.name} ${state} uniform keys`).toEqual(
            Object.keys(direct).sort(),
          );

          for (const [key, directValue] of Object.entries(direct)) {
            const cropValue = crop[key];
            if (key === 'u_oversampleScale') {
              expect(directValue, `${pattern.name} ${state} direct oversample scale`).toBe(1);
              expect(cropValue, `${pattern.name} ${state} crop oversample scale`)
                .toBe(OVERSAMPLE_SCALE);
              continue;
            }
            if (key === 'u_logicalResolution') {
              expect(directValue, `${pattern.name} ${state} direct logical resolution`)
                .toEqual([DIRECT_SIZE, DIRECT_SIZE]);
              expect(cropValue, `${pattern.name} ${state} crop logical resolution`)
                .toEqual([DIRECT_SIZE, DIRECT_SIZE]);
              continue;
            }
            if (key === 'u_logicalOffset') {
              expect(directValue, `${pattern.name} ${state} direct logical offset`)
                .toEqual([0, 0]);
              expect(cropValue, `${pattern.name} ${state} crop logical offset`)
                .toEqual([CROP_OFFSET, CROP_OFFSET]);
              continue;
            }
            expectScaledUniform(
              directValue,
              cropValue,
              scaled[key] ?? 1,
              `${pattern.name} ${state} g=${granularity} ${key}`,
            );
          }
        }
      }
    },
  );
});
