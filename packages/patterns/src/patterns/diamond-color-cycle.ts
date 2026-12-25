import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cycleSpeed',
    label: 'Cycle Speed',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * diamond-color-cycle — a tight diamond lattice in which every cell continuously
 * advances along the palette, so colors flow through the tiling like a marquee:
 * a cell's hue hands off to its neighbour's a moment later, producing a steady
 * chromatic drift across the rhombi.
 *
 * Motion: each diamond samples the palette at (index/N + phase/2π), wrapping
 * over 4s so the color ring returns to its start (t=0 ≡ t=4s).
 */
// scheme-mode: indexed — cells continuously interpolate around the fgColors ring
export const diamondColorCycle: PatternGenerator = {
  name: 'diamond-color-cycle',
  displayName: 'Diamond Color Cycle',
  description: 'A diamond lattice whose cells continuously advance through the palette so color flows across the rhombi like a chromatic marquee',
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
    const cycleSpeed = Math.round(getParam(options, paramDefs, 'cycleSpeed'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, cycleSpeed);
    const cols = Math.max(2, Math.round(5 * granularity));
    const rows = Math.max(2, Math.round(5 * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const palette = fgColors.length > 0 ? fgColors : [bg, bg];
    const n = palette.length;
    const turn = phase / (2 * Math.PI);

    function paletteAt(t: number): string {
      const u = ((t % 1) + 1) % 1;
      const f = u * n;
      const lo = Math.floor(f) % n;
      const hi = (lo + 1) % n;
      return lerpColor(palette[lo], palette[hi], f - Math.floor(f));
    }

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cx = c * cellW + cellW / 2;
        const cy = r * cellH + cellH / 2;
        const seed = (c + r) / Math.max(cols + rows, 1);
        ctx.fillStyle = paletteAt(seed + turn);
        ctx.beginPath();
        ctx.moveTo(cx, cy - cellH / 2);
        ctx.lineTo(cx + cellW / 2, cy);
        ctx.lineTo(cx, cy + cellH / 2);
        ctx.lineTo(cx - cellW / 2, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
