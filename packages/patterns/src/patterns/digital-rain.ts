import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'columns', label: 'Columns', min: 12, max: 60, step: 2, defaultValue: 30 },
  { type: 'slider', key: 'streamDensity', label: 'Stream Density', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'streamLength', label: 'Stream Length', min: 0.3, max: 1.5, step: 0.05, defaultValue: 0.8 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Digital rain — Matrix-style vertical streams of glyph dashes falling down
 * columns. Each column gets a stream starting at a seeded offset; cells fade
 * from a bright head to a dim tail. Granularity sizes the column width.
 */
// scheme-mode: semantic — bg as void, one fg color renders the glyph dashes
export const digitalRain: PatternGenerator = {
  name: 'digital-rain',
  displayName: 'Digital Rain',
  description: 'Falling matrix-style vertical glyph/dash streams',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = Math.max(6, Math.round(getParam(options, paramDefs, 'columns')));
    const streamDensity = getParam(options, paramDefs, 'streamDensity');
    const streamLength = getParam(options, paramDefs, 'streamLength');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const colW = (width / columns) / granularity;
    const glyphH = colW * 1.3;
    const nCols = Math.ceil(width / colW) + 4;
    const nRows = Math.ceil(height / glyphH) + 4;

    const glyphColor = fgColors[colorOffset % fgColors.length];
    const headColor = fgColors[(colorOffset + 1) % fgColors.length];
    const dashW = Math.max(1, colW * 0.55);

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colW);

    for (let col = -2; col < nCols; col++) {
      const x = (col + 0.5) * colW + ox;
      // Per-column seeded properties.
      const headRow = Math.floor(rand() * nRows);
      const streamLen = 3 + Math.floor(rand() * Math.max(1, nRows * streamLength));
      const active = rand() < streamDensity;
      if (x < -colW || x > width + colW) continue;
      if (!active) continue;

      for (let i = 0; i < streamLen; i++) {
        const row = headRow - i;
        const y = row * glyphH;
        if (y < -glyphH || y > height + glyphH) continue;
        const t = i / streamLen; // 0 = head, 1 = tail
        if (i === 0) {
          ctx.fillStyle = headColor;
        } else {
          ctx.fillStyle = withAlpha(glyphColor, Math.max(0.12, 1 - t));
        }
        // Render a glyph as 1-2 short dashes.
        ctx.fillRect(x - dashW / 2, y + glyphH * 0.15, dashW, Math.max(1, glyphH * 0.35));
        ctx.fillRect(x - dashW / 2, y + glyphH * 0.6, dashW, Math.max(1, glyphH * 0.22));
      }
    }
  },
};
