import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Floor Rows',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'columns',
    label: 'Floor Columns',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * vaporwave-scroll — the endless neon perspective floor: a one-point-perspective
 * grid receding to a horizon, with the horizontal floor lines scrolling toward
 * the viewer so the grid appears to rush forever forward.
 *
 * Motion: each horizontal line's depth coordinate is advanced by phase and
 * wrapped, with phase completing one loop over 4s so a line reaching the
 * foreground is replaced at the horizon seamlessly. Vertical lines are static
 * (perspective verticals); grid colours are fixed by the palette.
 */
// scheme-mode: indexed — neon grid lines use two fgColors over a dark bg
export const vaporwaveScroll: PatternGenerator = {
  name: 'vaporwave-scroll',
  displayName: 'Vaporwave Scroll',
  description: 'An endless one-point-perspective neon floor whose horizontal grid lines scroll toward the viewer and recycle at the horizon',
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
    const baseRows = Math.round(getParam(options, paramDefs, 'rows'));
    const baseCols = Math.round(getParam(options, paramDefs, 'columns'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales grid line density.
    const rows = Math.max(4, Math.round(baseRows * granularity));
    const cols = Math.max(4, Math.round(baseCols * granularity));

    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const lineA = palette[0];
    const lineB = palette[palette.length > 1 ? 1 : 0];

    const horizonY = height * 0.42;
    const cx = width / 2;
    const vanishX = cx;

    // Sky gradient above the horizon for the retro look.
    for (let y = 0; y < horizonY; y++) {
      ctx.fillStyle = lerpColor(lineB, bg, y / horizonY);
      ctx.fillRect(0, y, width, 1);
    }

    // Scrolling perspective floor: alternating filled bands between successive
    // depth lines, scrolled toward the viewer by `scroll` and wrapped so a band
    // reaching the foreground re-enters at the horizon (one band-span/loop).
    const scroll = loopPhase(options.timeSec, 4, 1) / (Math.PI * 2);
    const floorH = height - horizonY;
    for (let r = 0; r < rows + 4; r++) {
      const d0 = ((r / rows) + scroll) % 1;
      const d1 = (((r + 1) / rows) + scroll) % 1;
      // Skip the band that straddles the wrap seam (d1 < d0) to avoid a tear.
      if (d1 < d0) continue;
      const y0 = horizonY + d0 * d0 * floorH;
      const y1 = horizonY + d1 * d1 * floorH;
      ctx.fillStyle = lerpColor(lineA, lineB, r % 2 === 0 ? d0 : 1 - d0 * 0.5);
      ctx.fillRect(0, y0, width, Math.max(1, y1 - y0));
    }

    ctx.lineWidth = 1.5;

    // Vertical perspective lines fanning from the vanishing point.
    for (let c = 0; c <= cols; c++) {
      const fx = (c / cols) * width;
      ctx.strokeStyle = lineA;
      ctx.beginPath();
      ctx.moveTo(vanishX, horizonY);
      ctx.lineTo(fx, height);
      ctx.stroke();
    }
  },
};
