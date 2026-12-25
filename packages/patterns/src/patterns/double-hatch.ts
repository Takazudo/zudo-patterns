import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'angleSpread',
    label: 'Angle Spread',
    min: 10,
    max: 90,
    step: 5,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    // Base angle jitter range in degrees (hardcoded-const was ±15°).
    type: 'slider',
    key: 'baseAngleJitter',
    label: 'Base Angle Jitter',
    min: 0,
    max: 45,
    step: 5,
    defaultValue: 15,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Double Hatch — two overlaid sets of parallel hatch lines drawn at different
 * angles, producing a cross-hatched mesh. The two line families use different
 * palette colors and the angle between them is adjustable.
 */
// scheme-mode: semantic
export const doubleHatch: PatternGenerator = {
  name: 'double-hatch',
  displayName: 'Double Hatch',
  description: 'Two overlaid sets of parallel hatch lines at different angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const angleSpread = getParam(options, paramDefs, 'angleSpread');
    const baseLineWidth = getParam(options, paramDefs, 'lineWidth');
    const baseAngleJitter = getParam(options, paramDefs, 'baseAngleJitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const spacing = 16 / g;
    const lineWidth = Math.max(1, baseLineWidth / g);
    const diag = Math.sqrt(width * width + height * height);
    const cx = width / 2;
    const cy = height / 2;

    // First family slightly jittered, second offset by angleSpread.
    const baseAngle = (rand() * 2 - 1) * baseAngleJitter * (Math.PI / 180);
    const angles = [baseAngle, baseAngle + angleSpread * (Math.PI / 180)];

    const lineCount = Math.ceil(diag / spacing) + 4;

    for (let fam = 0; fam < angles.length; fam++) {
      const ang = angles[fam];
      const idx = wrapIndex(fam + colorOffset, fgColors.length);
      ctx.strokeStyle = fgColors[idx];
      ctx.lineWidth = lineWidth;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      // Normal direction to offset lines along.
      const nx = -dy;
      const ny = dx;

      for (let l = -Math.ceil(lineCount / 2); l < Math.ceil(lineCount / 2) + 2; l++) {
        const off = l * spacing;
        const px = cx + nx * off;
        const py = cy + ny * off;
        ctx.beginPath();
        ctx.moveTo(px - dx * diag, py - dy * diag);
        ctx.lineTo(px + dx * diag, py + dy * diag);
        ctx.stroke();
      }
    }
  },
};
