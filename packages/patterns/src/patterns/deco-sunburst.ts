import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'rayCount',
    label: 'Ray Count',
    type: 'slider',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  colorOffsetParam(),
];

const BASE_TILE = 100;

/**
 * deco-sunburst — radiating sunburst rays from a grid of centers.
 * Each grid cell hosts a sun whose alternating wedge rays fan out from the
 * center, evoking the classic Art-Deco rising-sun motif.
 */
// scheme-mode: semantic — bg from palette[0]; sunburst wedges from fg pool
export const decoSunburst: PatternGenerator = {
  name: 'deco-sunburst',
  displayName: 'Deco Sunburst',
  description: 'Grid of radiating Art-Deco sunbursts with alternating wedge rays',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(20, BASE_TILE * granularity);
    const radius = tile * 0.72;
    const rayCount = Math.max(6, Math.round(getParam(options, paramDefs, 'rayCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const wedge = (2 * Math.PI) / rayCount;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2;
        const cy = row * tile + tile / 2;
        if (cx + radius < 0 || cx - radius > width || cy + radius < 0 || cy - radius > height) continue;
        for (let i = 0; i < rayCount; i++) {
          // Alternate wedges so half the rays read as the spokes.
          if (i % 2 !== 0) continue;
          const a0 = i * wedge;
          const a1 = a0 + wedge;
          const ci = wrapIndex(Math.floor(i / 2) + colorOffset + baseShift + row + col, fgColors.length);
          ctx.fillStyle = fgColors[ci];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, radius, a0, a1);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
