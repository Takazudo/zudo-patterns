import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rays',
    label: 'Ray Count',
    type: 'slider',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

// scheme-mode: semantic
export const radiatingSunburstTiles: PatternGenerator = {
  name: 'radiating-sunburst-tiles',
  displayName: 'Radiating Sunburst Tiles',
  description: 'Tiles each filled with a many-rayed sun rosette meeting at the edges, the rays of neighbouring suns interlocking into a continuous shimmering radiant field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rays = Math.max(4, Math.round(getParam(options, paramDefs, 'rays')));

    const cell = Math.max(6, (Math.min(width, height) * 0.22) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    void bg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        const r = cell * 0.5;

        // Draw sunburst: triangular wedges alternating colors from fgColors
        for (let ray = 0; ray < rays; ray++) {
          const a0 = (ray / rays) * Math.PI * 2;
          const a1 = ((ray + 1) / rays) * Math.PI * 2;

          ctx.fillStyle = fgColors[ray % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, r, a0, a1);
          ctx.closePath();
          ctx.fill();
        }

        // Draw center disc
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.1, 0, Math.PI * 2);
        ctx.fillStyle = fgColors[(rays) % fgColors.length];
        ctx.fill();
      }
    }
  },
};
