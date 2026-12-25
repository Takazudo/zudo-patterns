import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'brickHeight',
    label: 'Brick Height',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * brick-lay-on — a running-bond wall that builds itself: bricks slide up into
 * their slot and fade in course-by-course from the bottom, like a bricklayer
 * laying each course in turn, then the cycle repeats seamlessly.
 *
 * Motion: a "laid fraction" travels up the wall with loopPhase; each brick's
 * vertical offset and alpha ease in as the laying front reaches its course.
 * A brick above the front sits at full offset/zero alpha (not yet placed).
 */
// scheme-mode: indexed — each course takes a palette color; bricks ease into place
export const brickLayOn: PatternGenerator = {
  name: 'brick-lay-on',
  displayName: 'Brick Lay-On',
  description: 'A brick wall that assembles itself course-by-course from the bottom up, each brick sliding up and fading into its slot as the laying front rises',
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
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bh = Math.max(4, Math.round(brickHeight / granularity));
    const bw = bh * 2;
    const mortar = Math.max(1, Math.round(bh * 0.18));

    const phase = loopPhase(options.timeSec, 4, 1);
    const front = phase / (2 * Math.PI); // 0..1 laying progress

    const rows = Math.ceil(height / bh) + 4;
    const cols = Math.ceil(width / bw) + 4;
    const visibleRows = Math.max(4, Math.ceil(height / bh));

    // Lay from the bottom row up: the bottom course is placed first, the top last.
    // A baseline keeps the lower courses already laid in the still-frame (t=0),
    // so the wall is never fully blank; the front then climbs to the top each loop.
    const laidFront = 0.25 + front; // 0.25..1.25 over the loop
    for (let r = -2; r < rows; r++) {
      const y = r * bh;
      const rowOffset = r % 2 === 0 ? 0 : bw / 2;
      // 0 at the bottom course, 1 at the top course — laying order.
      const rowFrac = 1 - r / visibleRows;
      // How far the front has passed this course (0 = untouched, 1 = fully laid).
      const local = Math.min(1, Math.max(0, (laidFront - rowFrac) * 2.5));
      if (local <= 0) continue;
      // Ease-out for slide + alpha.
      const ease = 1 - (1 - local) * (1 - local);
      const slide = (1 - ease) * bh * 1.5;
      ctx.globalAlpha = ease;
      for (let c = -2; c < cols; c++) {
        const x = c * bw + rowOffset;
        ctx.fillStyle = palette[((r + c) % palette.length + palette.length) % palette.length];
        ctx.fillRect(x, y - slide, bw - mortar, bh - mortar);
      }
    }
    ctx.globalAlpha = 1;
  },
};
