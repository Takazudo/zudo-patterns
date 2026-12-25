import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Scatter Jitter',
    min: 0,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'sizeSpread',
    label: 'Size Spread',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const SIZE_TIERS = [0.18, 0.3, 0.46];

/**
 * Graded sparkle constellation — four-point sparkle stars scattered across a
 * jittered grid at three graded size tiers (twinkle / mid / glint). Each sparkle
 * is a slender 4-point star with a bright diamond core, evoking a night-sky
 * constellation of glints rather than a uniform icon grid.
 */
// scheme-mode: semantic — bg + sparkle fills from fg pool
export const gradedSparkleConstellation: PatternGenerator = {
  name: 'graded-sparkle-constellation',
  displayName: 'Graded Sparkle Constellation',
  description: 'Scattered four-point sparkle stars at graded sizes with bright diamond cores, like a constellation of glints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const jitter = getParam(options, paramDefs, 'jitter');
    const sizeSpread = getParam(options, paramDefs, 'sizeSpread');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const drawSparkle = (cx: number, cy: number, r: number, color: string, core: string) => {
      const waist = r * 0.16;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + waist, cy - waist);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx + waist, cy + waist);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - waist, cy + waist);
      ctx.lineTo(cx - r, cy);
      ctx.lineTo(cx - waist, cy - waist);
      ctx.closePath();
      ctx.fill();

      // Bright diamond core glint.
      const cr = r * 0.26;
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.moveTo(cx, cy - cr);
      ctx.lineTo(cx + cr, cy);
      ctx.lineTo(cx, cy + cr);
      ctx.lineTo(cx - cr, cy);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() unconditionally to keep PRNG sequence stable.
        const jx = (rand() - 0.5) * 2 * jitter * cell;
        const jy = (rand() - 0.5) * 2 * jitter * cell;
        const tierRoll = rand();
        const ci = Math.floor(rand() * fgColors.length);

        const cx = col * cell + ox + cell / 2 + jx;
        const cy = row * cell + oy + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const tier = Math.min(SIZE_TIERS.length - 1, Math.floor(tierRoll * SIZE_TIERS.length));
        const base = SIZE_TIERS[tier];
        // sizeSpread widens or compresses the gap between tiers around the mid size.
        const r = cell * (0.32 + (base - 0.32) * sizeSpread);

        const color = fgColors[ci % fgColors.length];
        const core = fgColors[(ci + 2) % fgColors.length];
        drawSparkle(cx, cy, r, color, core);
      }
    }
  },
};
