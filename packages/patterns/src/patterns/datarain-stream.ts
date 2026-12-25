import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Rain Columns',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'fallCycles',
    label: 'Fall Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * datarain-stream — vertical digital-rain columns of stacked dash glyphs that
 * cascade downward, each column with a bright leading head fading to a dim tail.
 *
 * Motion: every column scrolls down by an integer number of cell heights over the
 * 4s loop (loopPhase), wrapping seamlessly so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — tail glyphs one fg, bright falling head another
export const datarainStream: PatternGenerator = {
  name: 'datarain-stream',
  displayName: 'Datarain Stream',
  description: 'Vertical columns of glowing dash glyphs cascade downward like falling code rain, each stream led by a bright head that fades into a trailing tail',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const columns = Math.round(getParam(options, paramDefs, 'columns'));
    const fallCycles = Math.round(getParam(options, paramDefs, 'fallCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const tailColor = palette[0];
    const headColor = palette[1 % palette.length];

    const cols = Math.max(4, Math.round(columns * granularity));
    const colW = width / cols;
    const glyphH = colW * 1.3;
    const rows = Math.ceil(height / glyphH) + 4;

    const phase = loopPhase(options.timeSec, 4, fallCycles);
    const frac = phase / (2 * Math.PI);

    for (let c = 0; c < cols + 4; c++) {
      const cx = c * colW + colW / 2;
      // rand: fixed per-column phase offset + glyph-on density pattern.
      const colOffset = rand();
      const density = 0.5 + rand() * 0.4;

      // Scroll offset for this column, in cells, wrapped.
      const scroll = (frac + colOffset) * rows;

      for (let r = 0; r < rows; r++) {
        // Position in the falling stream: 0 at head, increasing down the tail.
        const streamPos = (r - scroll) % rows;
        const pos = streamPos < 0 ? streamPos + rows : streamPos;
        const y = r * glyphH - glyphH;

        // Per-cell on/off uses deterministic hash of column+row+offset, not rand
        // (rand must stay fixed-count per frame).
        const lit = ((c * 131 + r * 71 + Math.floor(colOffset * 97)) % 100) / 100 < density;
        if (!lit) continue;

        const tail = Math.max(0, 1 - pos / rows);
        const isHead = pos < 1.2;
        ctx.fillStyle = isHead
          ? headColor
          : withAlpha(tailColor, 0.12 + 0.55 * tail);
        ctx.fillRect(cx - colW * 0.32, y + glyphH * 0.18, colW * 0.64, glyphH * 0.5);
      }
    }
  },
};
