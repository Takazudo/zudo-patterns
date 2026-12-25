import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'branchAngle',
    label: 'Vein Angle',
    type: 'slider',
    min: 0.2,
    max: 1.2,
    step: 0.02,
    defaultValue: 0.6,
  },
  {
    key: 'sideVeins',
    label: 'Side Veins',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'midribWidth',
    label: 'Midrib Width',
    type: 'slider',
    min: 0.01,
    max: 0.08,
    step: 0.005,
    defaultValue: 0.03,
  },
  colorOffsetParam(),
];

/**
 * Leaf Veins — a midrib runs through each cell with symmetric side-veins
 * branching off at a tunable angle, evoking pinnate leaf venation tiled
 * across the canvas.
 */
// scheme-mode: semantic — bg + vein strokes from fg pool
export const leafVeins: PatternGenerator = {
  name: 'leaf-veins',
  displayName: 'Leaf Veins',
  description: 'Branching pinnate leaf venation tiled across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const branchAngle = getParam(options, paramDefs, 'branchAngle');
    const sideVeins = Math.round(getParam(options, paramDefs, 'sideVeins'));
    const midribWidth = getParam(options, paramDefs, 'midribWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 2.5) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        // Consume rand() unconditionally for PRNG stability.
        const tilt = (rand() - 0.5) * 0.5;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const midColor = fgColors[(colorIdx + colorOffset) % fgColors.length];
        const sideColor = fgColors[(colorIdx + colorOffset + 1) % fgColors.length];

        const half = cell * 0.45;
        const baseX = cx;
        const topY = cy - half;
        const botY = cy + half;

        // Midrib
        ctx.strokeStyle = midColor;
        ctx.lineWidth = Math.max(1, cell * midribWidth);
        ctx.beginPath();
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);
        ctx.translate(-cx, -cy);
        ctx.moveTo(baseX, botY);
        ctx.lineTo(baseX, topY);
        ctx.stroke();

        // Side veins, symmetric pairs along the midrib
        ctx.strokeStyle = withAlpha(sideColor, 0.85);
        ctx.lineWidth = Math.max(0.5, cell * 0.015);
        const span = botY - topY;
        for (let i = 1; i <= sideVeins; i++) {
          const t = i / (sideVeins + 1);
          const vy = botY - t * span;
          const len = half * (1 - t * 0.6);
          ctx.beginPath();
          ctx.moveTo(baseX, vy);
          ctx.lineTo(baseX + Math.cos(branchAngle) * len, vy - Math.sin(branchAngle) * len);
          ctx.moveTo(baseX, vy);
          ctx.lineTo(baseX - Math.cos(branchAngle) * len, vy - Math.sin(branchAngle) * len);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  },
};
