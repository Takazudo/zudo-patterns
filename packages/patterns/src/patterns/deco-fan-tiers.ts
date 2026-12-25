import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fanColumns',
    label: 'Fan Columns',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'fanRibs',
    label: 'Ribs Per Fan',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Deco fan tiers — rows of overlapping Art-Deco scallop fans, each fan a
 * half-disc split into concentric color ribs, the rows tiled so the fans
 * interleave like roof tiles. A quintessential 1920s deco motif.
 */
// scheme-mode: semantic — bg + fan ribs from fg pool
export const decoFanTiers: PatternGenerator = {
  name: 'deco-fan-tiers',
  displayName: 'Deco Fan Tiers',
  description: 'Tiered Art-Deco scallop fans with concentric color ribs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const fanColumns = getParam(options, paramDefs, 'fanColumns');
    const fanRibs = Math.round(getParam(options, paramDefs, 'fanRibs'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const fanW = (width / fanColumns) / granularity;
    const radius = fanW / 2;
    const rowH = radius * 0.85;

    const cols = Math.ceil(width / fanW) + 4;
    const rows = Math.ceil(height / rowH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, fanW);

    const baseOffset = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      const stagger = (row & 1) ? fanW / 2 : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * fanW + ox + stagger + radius;
        const cy = row * rowH + oy;
        const colorPick = Math.floor(rand() * fgColors.length);

        if (cx < -fanW || cx > width + fanW || cy < -rowH || cy > height + rowH) continue;

        for (let rib = fanRibs; rib >= 1; rib--) {
          const r = (rib / fanRibs) * radius;
          ctx.fillStyle = fgColors[(colorPick + baseOffset + rib) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
