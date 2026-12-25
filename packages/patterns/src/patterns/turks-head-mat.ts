import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'matSize',
    label: 'Mat Size',
    min: 60,
    max: 240,
    step: 4,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'leadCount',
    label: 'Leads',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Turk's-head knot — a grid of circular woven knots, each a rosette of
 * interlocking loops typical of the sailor's Turk's-head mat. Loops are drawn
 * then crossing arcs are redrawn on top to fake the over-under weave.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const turksHeadMat: PatternGenerator = {
  name: 'turks-head-mat',
  displayName: "Turk's-Head Mat",
  description: 'Grid of circular Turk\'s-head woven knot rosettes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const matSize = getParam(options, paramDefs, 'matSize') / granularity;
    const leadCount = Math.round(getParam(options, paramDefs, 'leadCount'));
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cols = Math.ceil(width / matSize) + 4;
    const rows = Math.ceil(height / matSize) + 4;
    const radius = matSize * 0.42;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * matSize + matSize / 2;
        const cy = row * matSize + matSize / 2;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -matSize || cx > width + matSize || cy < -matSize || cy > height + matSize) continue;

        // Outer woven loops — a rose-like rosette with leadCount petals.
        const petals = leadCount;
        const steps = 180;
        ctx.strokeStyle = fgColors[colorBase % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI * 2;
          const r = radius * (0.7 + 0.3 * Math.cos(petals * t));
          const x = cx + Math.cos(t) * r;
          const y = cy + Math.sin(t) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Inner counter-loop to give the over-under braided look.
        ctx.strokeStyle = fgColors[(colorBase + 2) % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI * 2 + Math.PI / petals;
          const r = radius * (0.45 + 0.25 * Math.cos(petals * t));
          const x = cx + Math.cos(t) * r;
          const y = cy + Math.sin(t) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
