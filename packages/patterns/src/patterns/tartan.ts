import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'baseStripeWidth',
    // Pattern Granularity Refactor (pgen#2095/B4 A-type): relabelled backing slider (baseStripeWidth/zoom → baseStripeWidth).
    // PARAMKEY MISMATCH: locked table (pgen#2095) lists paramKey "stripeWidth" but the actual slider key is "baseStripeWidth".
    // Using the real key to avoid orphaning saved compositions; manager to adjudicate.
    label: 'Stripe Width (Granularity)',
    type: 'slider',
    min: 5,
    max: 60,
    step: 1,
    defaultValue: 30,
  },
  {
    key: 'stripeCount',
    label: 'Stripe Count',
    type: 'slider',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'stripeAlpha',
    label: 'Stripe Alpha',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Exposed hidden params (pgen#2461): width variety and accent line opacity.
  // Width spread: range multiplier max was hardcoded (min 0.4, spread 1.6). The
  // widthVariety slider replaces the hardcoded 1.6 spread (0 = uniform stripes).
  // seedRandomize:false keeps the default look (rand() is still drawn per stripe for width pick).
  { key: 'widthVariety', label: 'Width Variety', type: 'slider', min: 0, max: 2, step: 0.1, defaultValue: 1.6, advanced: true },
  // Woven accent line opacity. Was hardcoded 0.15. seedRandomize:false keeps default look.
  { key: 'accentOpacity', label: 'Accent Opacity', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.15, advanced: true },
];

/**
 * Tartan/plaid woven pattern.
 * Draws semi-transparent horizontal and vertical stripes of varying widths
 * using palette colors. The overlap creates the characteristic plaid look.
 */
// scheme-mode: semantic — bg + tartan thread colors from fg pool
export const tartan: PatternGenerator = {
  name: 'tartan',
  displayName: 'Tartan',
  description: 'Woven plaid pattern with overlapping semi-transparent stripes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Generate stripe pattern definition (widths + colors)
    const stripeWidth = Math.max(width, height) / getParam(options, paramDefs, 'baseStripeWidth');

    // Build a stripe sequence that will tile
    const stripeCount = getParam(options, paramDefs, 'stripeCount');
    const stripes: { width: number; color: string; alpha: number }[] = [];

    const alphaBase = getParam(options, paramDefs, 'stripeAlpha');
    const widthVariety = getParam(options, paramDefs, 'widthVariety');
    for (let i = 0; i < stripeCount; i++) {
      // Width variety slider replaces the hardcoded 1.6 multiplier spread.
      // When widthVariety=0 all stripes are uniform width (baseStripeWidth).
      const w = stripeWidth * (0.4 + rand() * widthVariety);
      const color = fgColors[Math.floor(rand() * fgColors.length)];
      const alpha = alphaBase - 0.2 + rand() * 0.4; // vary around base alpha
      stripes.push({ width: w, color, alpha });
    }

    // Compute total tile period to find phase origin for centering.
    const tilePeriod = stripes.reduce((sum, s) => sum + s.width, 0);
    // Anchor the tartan tile phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // Use centeredGridOrigin on the tile period so the boundary nearest center is pinned there.
    const { ox, oy: oyTartan } = centeredGridOrigin(width, height, tilePeriod);

    // Draw vertical stripes (repeating tile)
    ctx.save();
    let x = ox - tilePeriod; // start one tile-period before the centered phase offset
    while (x < width) {
      for (const stripe of stripes) {
        if (x > width) break;
        ctx.fillStyle = withAlpha(stripe.color, stripe.alpha);
        ctx.fillRect(x, 0, stripe.width, height);
        x += stripe.width;
      }
    }
    ctx.restore();

    // Draw horizontal stripes with multiply-like blending
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    let y = oyTartan - tilePeriod; // start one tile-period before the centered phase offset
    while (y < height) {
      for (const stripe of stripes) {
        if (y > height) break;
        ctx.fillStyle = withAlpha(stripe.color, stripe.alpha);
        ctx.fillRect(0, y, width, stripe.width);
        y += stripe.width;
      }
    }
    ctx.restore();

    // Add thin accent lines at stripe boundaries for woven texture
    const accentOpacity = getParam(options, paramDefs, 'accentOpacity');
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const accentColor = withAlpha(bg, accentOpacity);
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1;

    // Vertical accent lines
    x = ox - tilePeriod;
    while (x < width) {
      for (const stripe of stripes) {
        if (x > width) break;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
        x += stripe.width;
      }
    }

    // Horizontal accent lines
    y = oyTartan - tilePeriod;
    while (y < height) {
      for (const stripe of stripes) {
        if (y > height) break;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        y += stripe.width;
      }
    }
    ctx.restore();
  },
};
