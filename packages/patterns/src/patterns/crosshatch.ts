import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// fg-color index options: 7 fg slots in the shuffled palette
const FG_COLOR_OPTIONS = [
  { value: 0, label: 'Color 1' },
  { value: 1, label: 'Color 2' },
  { value: 2, label: 'Color 3' },
  { value: 3, label: 'Color 4' },
  { value: 4, label: 'Color 5' },
  { value: 5, label: 'Color 6' },
  { value: 6, label: 'Color 7' },
];

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1,
  },
  {
    // hatch angle slider: 15–75° range; default 45° (current baked value)
    type: 'slider',
    key: 'hatchAngle',
    label: 'Hatch Angle',
    min: 15,
    max: 75,
    step: 5,
    defaultValue: 45,
    advanced: true,
  },
  {
    // rng-choice: which fg color slot draws the first hatch direction
    type: 'select',
    key: 'colorIndex1',
    label: 'Color 1 (fg slot)',
    options: FG_COLOR_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
  {
    // rng-choice: which fg color slot draws the second hatch direction
    type: 'select',
    key: 'colorIndex2',
    label: 'Color 2 (fg slot)',
    options: FG_COLOR_OPTIONS,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Crosshatch — dense overlapping diagonal hatch lines in two directions.
 * Denser than grid-diagonal; uses two fg colors for visual depth.
 * Classic pen-and-ink drawing technique rendered as an even background texture.
 */
// scheme-mode: semantic
export const crosshatch: PatternGenerator = {
  name: 'crosshatch',
  displayName: 'Crosshatch',
  description: 'Dense overlapping diagonal hatch lines in two colors — pen-and-ink texture',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const hatchAngle = getParam(options, paramDefs, 'hatchAngle');
    const colorIndex1 = Math.round(getParam(options, paramDefs, 'colorIndex1'));
    const colorIndex2 = Math.round(getParam(options, paramDefs, 'colorIndex2'));

    // Denser spacing than grid-diagonal — crosshatch reads as a texture
    const spacing = Math.max(width, height) / (20 * granularity);
    const diag = Math.sqrt(width * width + height * height);
    const lineCount = Math.ceil(diag / spacing) + 4;
    // Anchor the hatch grid phase about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". ox phases the line set so the line nearest
    // the canvas center passes through it. At granularity=1 ox vanishes.
    const { ox } = centeredGridOrigin(width, height, spacing);

    ctx.lineWidth = lineWidth;
    ctx.setLineDash([]);

    const angleRad = (hatchAngle * Math.PI) / 180;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    // Extend lines far enough to cover the canvas at any angle. At shallow angles
    // the y-span of a diag-length segment can be less than the canvas height, so
    // we scale the line half-length up so both x and y projections exceed diag.
    // minSinCos is bounded away from 0 (hatchAngle is 15–75°) so the divisor is safe.
    const minSinCos = Math.min(Math.abs(sin), Math.abs(cos));
    const lineHalf = diag / minSinCos;

    // First hatch direction: +angle
    ctx.strokeStyle = fgColors[colorIndex1 % fgColors.length];
    for (let i = -lineCount; i < lineCount; i++) {
      const offset = i * spacing + ox;
      ctx.beginPath();
      ctx.moveTo(offset - lineHalf * cos, -lineHalf * sin);
      ctx.lineTo(offset + lineHalf * cos, lineHalf * sin);
      ctx.stroke();
    }

    // Second hatch direction: -angle (use second fg color for depth)
    ctx.strokeStyle = fgColors[colorIndex2 % fgColors.length];
    for (let i = -lineCount; i < lineCount; i++) {
      const offset = i * spacing + ox;
      ctx.beginPath();
      ctx.moveTo(width - offset + lineHalf * cos, -lineHalf * sin);
      ctx.lineTo(width - offset - lineHalf * cos, lineHalf * sin);
      ctx.stroke();
    }
  },
};
