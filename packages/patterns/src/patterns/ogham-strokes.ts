import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Cell Size (Granularity)' }),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    key: 'maxStrokes',
    label: 'Max Strokes',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 4,
  },
];

/**
 * Ogham Strokes — Ogham-style tally strokes across a central stemline grid.
 * Each row carries a horizontal stemline; per cell a seeded count of strokes
 * crosses or sits above/below the line, mimicking carved Ogham letters.
 */
// scheme-mode: semantic — bg + stemline + tally strokes from fg pool
export const oghamStrokes: PatternGenerator = {
  name: 'ogham-strokes',
  displayName: 'Ogham Strokes',
  description: 'Ogham-style tally strokes across a central stemline grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strokeFactor = getParam(options, paramDefs, 'strokeWidth');
    const maxStrokes = Math.max(2, Math.round(getParam(options, paramDefs, 'maxStrokes')));

    const cellW = Math.max(8, (Math.max(width, height) / 16) / granularity);
    const rowH = cellW * 3;
    const lineWidth = Math.max(1, cellW * strokeFactor);
    const armLen = cellW * 0.9;

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    ctx.lineCap = 'round';
    ctx.lineWidth = lineWidth;

    for (let row = -2; row < rows; row++) {
      const stemY = row * rowH + oy + rowH / 2;
      const stemColorIdx = Math.floor(rand() * fgColors.length);
      if (stemY < -rowH || stemY > height + rowH) continue;

      // draw the stemline for this row
      ctx.strokeStyle = fgColors[wrapIndex(stemColorIdx, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(0, stemY);
      ctx.lineTo(width, stemY);
      ctx.stroke();

      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + ox + cellW / 2;
        // seeded glyph: count of strokes and which side of the stemline
        const count = 1 + Math.floor(rand() * maxStrokes);
        const side = Math.floor(rand() * 3); // 0 below, 1 above, 2 across
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -cellW || cx > width + cellW) continue;

        ctx.strokeStyle = fgColors[wrapIndex(colorIdx, fgColors.length)];
        const spacing = cellW / (count + 1);
        for (let i = 0; i < count; i++) {
          const sx = col * cellW + ox + (i + 1) * spacing;
          ctx.beginPath();
          if (side === 0) {
            ctx.moveTo(sx, stemY);
            ctx.lineTo(sx, stemY + armLen);
          } else if (side === 1) {
            ctx.moveTo(sx, stemY);
            ctx.lineTo(sx, stemY - armLen);
          } else {
            // across, slightly slanted (vowel-style notch)
            ctx.moveTo(sx - armLen * 0.3, stemY - armLen * 0.5);
            ctx.lineTo(sx + armLen * 0.3, stemY + armLen * 0.5);
          }
          ctx.stroke();
        }
      }
    }
  },
};
