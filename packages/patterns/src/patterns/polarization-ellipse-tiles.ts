import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;
const ELLIPSE_FLATTENING_RESPONSE = 0.9;
const MAX_STROKE_TO_MAJOR_RADIUS = 0.2;
const MIN_RENDERED_STROKE_WIDTH = 0.75;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileScale',
    label: 'Tile Scale',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'eccentricityRange',
    label: 'Eccentricity Range',
    min: 0,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.75,
  },
  {
    type: 'slider',
    key: 'angleTwist',
    label: 'Polarization Angle Twist',
    min: 0,
    max: 2.4,
    step: 0.05,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Ellipse Stroke Width',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam({ label: 'Polarization Granularity' }),
];

function positiveModulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Polarization Ellipse Tiles — each sample is a polarization-state glyph.
 * Neighboring glyphs share an analytic angle/eccentricity field, so they read
 * as measurements of one coherent wavefront rather than repeated ovals or a
 * floral tessellation.
 */
// scheme-mode: cyclic — the coherent state phase advances through the shuffled foreground ramp
export const polarizationEllipseTiles: PatternGenerator = {
  name: 'polarization-ellipse-tiles',
  schemeMode: 'cyclic',
  displayName: 'Polarization Ellipse Tiles',
  description:
    'A coherent sampled polarization field whose ellipse angle and eccentricity vary smoothly across the canvas while successive states cycle through the foreground ramp.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileScale = getParam(options, paramDefs, 'tileScale');
    const eccentricityRange = getParam(options, paramDefs, 'eccentricityRange');
    const angleTwist = getParam(options, paramDefs, 'angleTwist');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const cropOffsetX = (width - logicalWidth) * 0.5;
    const cropOffsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const pitch = minDim / Math.max(1, tileScale * granularity);

    // Draws occur after the canonical cyclic prologue. They translate the
    // sampling lattice and rotate the entire smooth state field per seed.
    const latticeOffsetX = (rand() - 0.5) * pitch;
    const latticeOffsetY = (rand() - 0.5) * pitch;
    const fieldPhase = rand() * TWO_PI;
    const colors = fgColors.length > 0 ? fgColors : [bg];
    const majorRadius = pitch * 0.35;
    // A wide user-selected stroke must not consume the visible difference
    // between the major and minor axes when tile density is also high.
    // Keep the control causal at ordinary scale, then cap it only where the
    // requested width would turn small ellipses into circular-looking rings.
    const renderedStrokeWidth = Math.min(
      strokeWidth,
      Math.max(MIN_RENDERED_STROKE_WIDTH, majorRadius * MAX_STROKE_TO_MAJOR_RADIUS),
    );

    // Draw logical paths under one crop translation so ellipse tessellation
    // sees the same small signed lattice coordinates as the direct render.
    ctx.save();
    ctx.translate(cropOffsetX, cropOffsetY);
    ctx.lineWidth = renderedStrokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const columns = Math.ceil(logicalWidth / pitch) + 4;
    const rows = Math.ceil(logicalHeight / pitch) + 4;
    for (let row = -2; row < rows; row++) {
      const cy = row * pitch + pitch * 0.5 + latticeOffsetY;
      for (let column = -2; column < columns; column++) {
        const cx = column * pitch + pitch * 0.5 + latticeOffsetX;
        const nx = (cx - logicalWidth * 0.5) / minDim;
        const ny = (cy - logicalHeight * 0.5) / minDim;

        // Both scalar fields are low-frequency and continuous. The angle is
        // not derived from row/column parity, and eccentricity is not random,
        // which rules out identical wallpaper and per-tile floral jitter.
        const angle = fieldPhase * 0.13
          + angleTwist
            * (
              Math.PI * 0.82 * nx
              + 0.72 * Math.sin(TWO_PI * (ny * 0.46) + fieldPhase * 0.31)
            );
        const eccentricityWave = 0.5
          + 0.5 * Math.sin(
            TWO_PI * (nx * 0.62 + ny * 0.41) + fieldPhase,
          );
        const eccentricity = Math.min(
          0.97,
          eccentricityRange * (0.18 + 0.82 * eccentricityWave),
        );
        // Drive visible axis compression linearly. The mathematical
        // sqrt(1-e²) conversion has a nearly flat response near zero: the
        // canonical frozen value e=0.25 produced a 0.968 axis ratio, so its
        // smooth eccentricity and angle fields collapsed into identical
        // circles once the frozen wide stroke was applied.
        const minorRadius = majorRadius * (1 - eccentricity * ELLIPSE_FLATTENING_RESPONSE);
        const colorPhase = Math.floor(eccentricityWave * colors.length)
          + column
          + row * 2;

        ctx.strokeStyle = colors[positiveModulo(colorPhase, colors.length)];
        ctx.beginPath();
        ctx.ellipse(cx, cy, majorRadius, minorRadius, angle, 0, TWO_PI);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
