import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridCount',
    label: 'Toss Grid Count',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Position Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'sizeVar',
    label: 'Size Variation',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'fillChance',
    label: 'Fill Chance',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  granularityParam(),
];

/**
 * Confetti Toss Field — jittered grid of small confetti dots in mixed colors
 * and sizes, evoking tossed party confetti settled across the canvas.
 */
// scheme-mode: semantic — bg + confetti dots from fg pool
export const confettiTossField: PatternGenerator = {
  name: 'confetti-toss-field',
  displayName: 'Confetti Toss Field',
  description: 'Jittered grid of mixed-color confetti dots like tossed party confetti',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridCount = getParam(options, paramDefs, 'gridCount');
    const jitter = getParam(options, paramDefs, 'jitter');
    const sizeVar = getParam(options, paramDefs, 'sizeVar');
    const fillChance = getParam(options, paramDefs, 'fillChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridCount / granularity;
    const baseR = cell * 0.28;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Guaranteed central confetto.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, baseR), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * jitter;
        const jy = (rand() - 0.5) * cell * jitter;
        const sz = rand();
        const colorPick = rand();
        const keep = rand();

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (keep > fillChance) continue;

        const r = baseR * (1 - sizeVar * 0.5 + sz * sizeVar);
        if (r < 0.4) continue;
        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[idx];
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
