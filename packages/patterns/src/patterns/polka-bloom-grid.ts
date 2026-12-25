import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'dotRatio',
    label: 'Dot Ratio',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'bloomRatio',
    label: 'Bloom Halo Ratio',
    min: 1,
    max: 2,
    step: 0.05,
    defaultValue: 1.4,
  },
  {
    type: 'slider',
    key: 'colorJitter',
    label: 'Color Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Polka Bloom Grid — classic polka dots on an even grid, each dot wrapped in a
 * softer translucent halo "bloom" so the field reads as glowing spots.
 */
// scheme-mode: semantic — bg + dot/halo colors from fg pool
export const polkaBloomGrid: PatternGenerator = {
  name: 'polka-bloom-grid',
  displayName: 'Polka Bloom Grid',
  description: 'Even polka-dot grid with soft glowing halos around each dot',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const dotRatio = getParam(options, paramDefs, 'dotRatio');
    const bloomRatio = getParam(options, paramDefs, 'bloomRatio');
    const colorJitter = getParam(options, paramDefs, 'colorJitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const radius = (cell * dotRatio) / 2;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Guarantee a visible center dot even at tiny canvases.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, radius), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const pick = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const idx = Math.floor(pick * fgColors.length * (1 + colorJitter)) % fgColors.length;
        const dotColor = fgColors[idx];
        const haloColor = fgColors[(idx + 1) % fgColors.length];

        // Soft bloom halo behind the dot.
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = haloColor;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, radius * bloomRatio), 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = 1;
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, radius), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  },
};
