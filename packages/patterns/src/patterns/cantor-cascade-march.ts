import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'levels',
    label: 'Cantor Levels',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'gap',
    label: 'Bar Gap',
    min: 1.5,
    max: 4,
    step: 0.1,
    defaultValue: 2.4,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * cantor-cascade-march — the Cantor set rendered as a stack of progressively
 * fragmented bars, each row sliding horizontally with a depth-staggered offset
 * so the removed-middle-thirds shimmer like a marquee cascading down the frame.
 *
 * Motion: a horizontal march offset (integer laps over 4s) is scaled per level,
 * so each Cantor row slides at its own rate; bars wrap by their own width so the
 * marquee is seamless and t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each Cantor level (row) takes the next fgColor
export const cantorCascadeMarch: PatternGenerator = {
  name: 'cantor-cascade-march',
  displayName: 'Cantor Cascade March',
  description: 'The Cantor set as a stack of fragmenting bars, each row sliding at its own depth-staggered rate like a marquee cascading down the frame',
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

    const { width, height } = options;
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const gap = getParam(options, paramDefs, 'gap');
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const march = phase / (2 * Math.PI);

    const rowH = height / (levels + 1);
    // Granularity scales the bar thickness (≥1 dimension honoured).
    const barH = Math.max(1, rowH * 0.55 * granularity);

    // Recursively collect Cantor intervals at the given level.
    const collect = (start: number, len: number, lvl: number, out: Array<[number, number]>): void => {
      if (lvl === 0) {
        out.push([start, len]);
        return;
      }
      const third = len / 3;
      collect(start, third, lvl - 1, out);
      collect(start + 2 * third, third, lvl - 1, out);
    };

    for (let lvl = 0; lvl <= levels; lvl++) {
      const bars: Array<[number, number]> = [];
      collect(0, width, lvl, bars);
      const y = rowH * 0.5 + lvl * rowH;
      ctx.fillStyle = palette[lvl % palette.length];
      // Each row marches at its own rate; wrap by width for a seamless loop.
      const shift = (march * (lvl + 1) * width) % width;
      for (const [sx, len] of bars) {
        const drawLen = Math.max(0.5, len - gap);
        let bx = (sx + shift) % width;
        if (bx < 0) bx += width;
        ctx.fillRect(bx, y - barH / 2, drawLen, barH);
        // Draw the wrap-around remainder so bars enter from the left edge.
        if (bx + drawLen > width) {
          ctx.fillRect(bx - width, y - barH / 2, drawLen, barH);
        }
      }
    }
  },
};
