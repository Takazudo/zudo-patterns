import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'brickHeight',
    label: 'Brick Height',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 11,
  },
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
 * brick-color-cycle — a running-bond brick wall (each course offset half a brick)
 * whose bricks hold their geometry while the palette scrolls vertically through
 * the courses, so each row's color advances to the next palette hue over the loop.
 *
 * Motion: a course's color samples a palette ramp at (row index + loopPhase),
 * so the wall appears to recolor course-by-course from top to bottom. Geometry
 * is fixed — distinct from any sliding/marching brick pattern.
 */
// scheme-mode: gradient — courses sample a moving position along the palette ramp
export const brickColorCycle: PatternGenerator = {
  name: 'brick-color-cycle',
  displayName: 'Brick Color Cycle',
  description: 'A running-bond brick wall whose courses stay fixed while the palette scrolls down through them, advancing each row to the next hue every loop',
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
    const brickHeight = getParam(options, paramDefs, 'brickHeight');
    const cycleSpeed = Math.round(getParam(options, paramDefs, 'cycleSpeed'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales brick footprint: higher granularity = finer bricks.
    const bh = Math.max(4, Math.round(brickHeight / granularity));
    const bw = bh * 2;
    const mortar = Math.max(1, Math.round(bh * 0.18));

    const phase = loopPhase(options.timeSec, 4, cycleSpeed);
    const sweep = phase / (2 * Math.PI); // 0..1 per cycle

    const sampleColor = (t: number): string => {
      const u = ((t % 1) + 1) % 1;
      const scaled = u * palette.length;
      const lo = Math.floor(scaled) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], scaled - Math.floor(scaled));
    };

    const rows = Math.ceil(height / bh) + 4;
    const cols = Math.ceil(width / bw) + 4;
    for (let r = -2; r < rows; r++) {
      const y = r * bh;
      const rowOffset = r % 2 === 0 ? 0 : bw / 2;
      const courseT = r / Math.max(4, rows) + sweep;
      for (let c = -2; c < cols; c++) {
        const x = c * bw + rowOffset;
        // Each brick in a course is nudged one ramp step apart for a subtle gradient.
        ctx.fillStyle = sampleColor(courseT + (c * 0.04));
        ctx.fillRect(x, y, bw - mortar, bh - mortar);
      }
    }
  },
};
