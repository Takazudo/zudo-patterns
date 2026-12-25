import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'busCount', label: 'Bus Lines', min: 6, max: 40, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'tapDensity', label: 'Tap Density', min: 0.05, max: 0.6, step: 0.05, defaultValue: 0.25 },
  { type: 'slider', key: 'tapLength', label: 'Tap Length', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.6 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Bus routes — parallel horizontal data-bus lines, each with branch taps that
 * drop perpendicularly to a junction dot. Evokes a backplane / bus diagram.
 * Granularity sets the line spacing (count of lines that fit). Tap presence per
 * segment is a seeded draw.
 */
// scheme-mode: semantic — bg as board; bus lines + junction dots from fg pool
export const busRoutes: PatternGenerator = {
  name: 'bus-routes',
  displayName: 'Bus Routes',
  description: 'Parallel tracks running across the canvas with short branch lines tapping off them and dots at the junctions, resembling a circuit board or transit map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const busCount = Math.max(2, Math.round(getParam(options, paramDefs, 'busCount')));
    const tapDensity = getParam(options, paramDefs, 'tapDensity');
    const tapLength = getParam(options, paramDefs, 'tapLength');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const spacing = (height / busCount) / granularity;
    const nLines = Math.ceil(height / spacing) + 4;
    const tapStep = Math.max(6, spacing * 0.8);
    const nTaps = Math.ceil(width / tapStep) + 4;

    const lineW = Math.max(1, spacing * 0.12);
    const tapW = Math.max(0.8, lineW * 0.7);
    const dotR = Math.max(1, spacing * 0.14);

    ctx.lineCap = 'round';

    // Center the bus-line rows about the canvas center (oy) and tap columns (ox).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    for (let i = -2; i < nLines; i++) {
      const y = (i + 0.5) * spacing + oy;
      const lineColor = fgColors[((i + colorOffset) % fgColors.length + fgColors.length) % fgColors.length];
      const tapColor = fgColors[((i + colorOffset + 1) % fgColors.length + fgColors.length) % fgColors.length];
      const tapDir = rand() < 0.5 ? -1 : 1; // taps drop up or down
      const onCanvas = y >= -spacing && y <= height + spacing;

      // Pre-roll tap decisions unconditionally for PRNG stability.
      const taps: boolean[] = [];
      for (let t = -2; t < nTaps; t++) taps.push(rand() < tapDensity);

      if (!onCanvas) continue;

      // Main bus line.
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      // Branch taps + junction dots.
      ctx.strokeStyle = tapColor;
      ctx.lineWidth = tapW;
      for (let t = -2; t < nTaps; t++) {
        if (!taps[t + 2]) continue;
        const x = (t + 0.5) * tapStep + ox;
        if (x < -tapStep || x > width + tapStep) continue;
        const ey = y + tapDir * spacing * tapLength;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, ey);
        ctx.stroke();
        ctx.fillStyle = lighten(tapColor, 0.15);
        ctx.beginPath();
        ctx.arc(x, ey, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
