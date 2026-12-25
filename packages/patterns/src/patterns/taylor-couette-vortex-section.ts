import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Vortex Band Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'vortexAspect',
    label: 'Vortex Aspect',
    min: 0.25,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'wallGap',
    label: 'Wall Gap',
    min: 0.08,
    max: 0.28,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'sectionSkew',
    label: 'Section Skew',
    min: -0.45,
    max: 0.45,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam({ label: 'Band Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function positiveModulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Taylor–Couette Vortex Section — a meridional section through the annular
 * gap. Nested closed streamfunction contours fill each axial cell, and their
 * highlight direction alternates from band to band to show counter-rotating
 * toroidal rolls. Oppositely hatched rails imply the rotating cylinder walls.
 * This is deliberately a bounded flow section rather than stripes or a free
 * swirl field.
 */
// scheme-mode: indexed — wall rails and streamfunction contours use palette[0..7]
export const taylorCouetteVortexSection: PatternGenerator = {
  name: 'taylor-couette-vortex-section',
  displayName: 'Taylor–Couette Vortex Section',
  description:
    'A clean section between rotating walls, filled by stacked toroidal vortex cells whose circulation alternates from band to band.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const bandCount = getParam(options, paramDefs, 'bandCount');
    const vortexAspect = getParam(options, paramDefs, 'vortexAspect');
    const wallGap = getParam(options, paramDefs, 'wallGap');
    const sectionSkew = getParam(options, paramDefs, 'sectionSkew');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;

    const requestedBands = Math.max(1, bandCount * granularity);
    const requestedBandDensity = requestedBands / Math.max(1, logicalHeight);
    // Closed rolls need enough native pixels for a separatrix, a body, and a
    // circulation core. Above that density, preserve a visible response to
    // both bandCount and granularity while compressing it into a legible
    // range. Expressing the rule as bands-per-pixel makes a 3x granularity
    // render at 3x dimensions exactly scale with its native counterpart.
    const legibleBandDensity = 1 / 48;
    const effectiveBandDensity = requestedBandDensity <= legibleBandDensity
      ? requestedBandDensity
      : legibleBandDensity + (requestedBandDensity - legibleBandDensity) * 0.1;
    const effectiveBands = Math.max(1, effectiveBandDensity * logicalHeight);
    const pitch = logicalHeight / effectiveBands;
    // Keep the meridional channel responsive on wide canvases. Letting its
    // width grow without an aspect cap turns otherwise closed cells into long
    // colored lines at 16:9.
    const sectionSpan = Math.min(logicalWidth, logicalHeight * 1.35);
    const requestedGapWidth = sectionSpan * (1 - wallGap * 2);
    const leftWall = offsetX + logicalWidth * 0.5 - requestedGapWidth * 0.5;
    const rightWall = offsetX + logicalWidth * 0.5 + requestedGapWidth * 0.5;
    const gapWidth = Math.max(2, rightWall - leftWall);
    const centerX = (leftWall + rightWall) * 0.5;
    const centerY = offsetY + logicalHeight * 0.5;
    const wallWidth = Math.max(1, Math.min(logicalWidth, logicalHeight) * 0.018);
    const densityPressure = clamp01(
      (requestedBandDensity - legibleBandDensity) / (legibleBandDensity * 2),
    );
    const footprintScale = 1 - densityPressure * 0.16;
    const radiusX = gapWidth
      * 0.5
      * Math.min(0.91, 0.56 + 0.47 * vortexAspect)
      * footprintScale;
    // Keep a visible axial separatrix between neighboring rolls. The former
    // half-pitch radius made cells touch exactly; at g3 their seven palette
    // contours then collapsed into a continuous diagonal stripe field.
    const cellHalfHeight = 0.38 + vortexAspect * 0.05;
    const detailAmount = clamp01((granularity - 0.5) / 2.5);

    const colors: Array<[number, number, number]> = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)) as [number, number, number]);
    }

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let bucket = 0;
        const leftDistance = Math.abs(x - leftWall);
        const rightDistance = Math.abs(x - rightWall);

        if (leftDistance <= wallWidth || rightDistance <= wallWidth) {
          // Opposite diagonal hatch phase on the two rails conveys opposite
          // wall travel without adding arrows that disappear at thumbnail size.
          const isLeft = leftDistance <= rightDistance;
          const logicalX = x - offsetX;
          const logicalY = y - offsetY;
          const hatchCoord = (logicalY + (isLeft ? logicalX : -logicalX) * 0.75)
            / (wallWidth * 3);
          bucket = positiveModulo(Math.floor(hatchCoord), 2) === 0 ? 7 : 4;
        } else if (x > leftWall && x < rightWall) {
          // Shear only the section coordinate; the walls remain clean and
          // parallel. Center-rooting keeps granularity changes visually stable.
          const axial = (y - centerY + sectionSkew * (x - centerX)) / pitch;
          const bandIndex = Math.floor(axial + 0.5);
          const localY = axial - bandIndex;
          const nx = (x - centerX) / Math.max(1e-9, radiusX);
          const ny = localY / cellHalfHeight;
          const radiusSquared = nx * nx + ny * ny;

          if (radiusSquared < 1) {
            // Use broad nested zones rather than quantizing the streamfunction
            // into seven thin rings. A localized core changes side in adjacent
            // cells, making counter-rotation readable even when the palette is
            // reduced to one or two foreground colors.
            const direction = positiveModulo(bandIndex, 2) === 0 ? 1 : -1;
            bucket = 7;

            const innerBoundary = 0.48 + detailAmount * 0.14;
            if (radiusSquared < innerBoundary) bucket = 2;

            const coreX = direction * (0.24 + detailAmount * 0.05);
            const coreRadiusX = 0.2 + detailAmount * 0.04;
            const coreRadiusY = 0.3 + detailAmount * 0.04;
            const coreDistance = ((nx - coreX) / coreRadiusX) ** 2
              + (ny / coreRadiusY) ** 2;
            if (coreDistance < 1) bucket = direction > 0 ? 1 : 4;
          } else {
            // Dark separatrices lie between cells and along the wall-adjacent
            // return flow; this makes closed rolls instead of color stripes.
            bucket = 0;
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
