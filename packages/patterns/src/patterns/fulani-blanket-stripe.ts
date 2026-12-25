import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stripeDivisions',
    label: 'Stripe Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 16,
  },
  {
    // Fraction of stripes carrying an embedded diamond-accent column.
    type: 'slider',
    key: 'accentChance',
    label: 'Diamond Accents',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    // Vertical repeat of the diamond accents within an accent stripe.
    type: 'slider',
    key: 'accentRepeat',
    label: 'Accent Repeat',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * fulani-blanket-stripe — Fulani (Khasa) wedding-blanket warp striping: tall vertical
 * stripes of alternating palette colors, a subset of which carry a running column of
 * embedded diamond accents, recalling the prestige strip-woven wool blankets.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const fulaniBlanketStripe: PatternGenerator = {
  name: 'fulani-blanket-stripe',
  displayName: 'Fulani Blanket Stripe',
  description: 'Vertical warp stripes with embedded running diamond accent columns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'stripeDivisions');
    const accentChance = getParam(options, paramDefs, 'accentChance');
    const accentRepeat = Math.max(2, Math.round(getParam(options, paramDefs, 'accentRepeat')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const stripeW = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / stripeW) + 4;
    const { ox } = centeredGridOrigin(width, height, stripeW);

    const dh = height / accentRepeat;

    for (let col = -2; col < cols; col++) {
      const x = col * stripeW + ox;

      const colIdx = Math.floor(rand() * fgColors.length);
      const accIdx = Math.floor(rand() * fgColors.length);
      const accentRoll = rand();

      if (x < -stripeW || x > width + stripeW) continue;

      const base = fgColors[colIdx % fgColors.length];
      ctx.fillStyle = base;
      ctx.fillRect(x, 0, stripeW, height);

      // Embedded running diamond accent column.
      if (accentRoll < accentChance) {
        ctx.fillStyle = fgColors[accIdx % fgColors.length];
        const cxv = x + stripeW / 2;
        const half = Math.min(stripeW, dh) * 0.4;
        for (let d = -1; d <= accentRepeat; d++) {
          const cyv = d * dh + dh / 2;
          ctx.beginPath();
          ctx.moveTo(cxv, cyv - half);
          ctx.lineTo(cxv + half, cyv);
          ctx.lineTo(cxv, cyv + half);
          ctx.lineTo(cxv - half, cyv);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
