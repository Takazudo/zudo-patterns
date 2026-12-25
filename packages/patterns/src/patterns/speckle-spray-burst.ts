import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'burstCount',
    label: 'Burst Count',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'sprayPerBurst',
    label: 'Spray Per Burst',
    min: 20,
    max: 300,
    step: 5,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'spread',
    label: 'Spray Spread',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'fleckSize',
    label: 'Fleck Size',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Speckle Spray Burst — fine speckle flecks sprayed in gaussian-ish clusters
 * around a few burst centers, like an airbrush stippling.
 */
// scheme-mode: semantic — bg + speckle flecks from fg pool
export const speckleSprayBurst: PatternGenerator = {
  name: 'speckle-spray-burst',
  displayName: 'Speckle Spray Burst',
  description: 'Fine airbrush-style speckle flecks sprayed around burst centers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const burstCount = Math.round(getParam(options, paramDefs, 'burstCount'));
    const sprayPerBurst = Math.round(getParam(options, paramDefs, 'sprayPerBurst'));
    const spread = getParam(options, paramDefs, 'spread');
    const fleckSize = getParam(options, paramDefs, 'fleckSize') * getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const radius = Math.max(0.5, fleckSize / 2);
    const area = width * height;

    const drawFleck = (x: number, y: number, idx: number): void => {
      ctx.fillStyle = fgColors[idx % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    };

    // Guarantee at least one fleck.
    drawFleck(width / 2, height / 2, 0);

    let drawn = 0;
    for (let b = 0; b < burstCount; b++) {
      const bx = rand() * width;
      const by = rand() * height;
      const colorIdx = Math.floor(rand() * fgColors.length);
      for (let s = 0; s < sprayPerBurst; s++) {
        const a = rand() * Math.PI * 2;
        // sum of two rand() approximates a bell curve toward the center
        const dist = ((rand() + rand()) / 2) * spread * minDim;
        const x = bx + Math.cos(a) * dist;
        const y = by + Math.sin(a) * dist;
        if (x < 0 || x > width || y < 0 || y > height) continue;
        drawFleck(x, y, colorIdx + (s % 2));
        // Bound total work to the canvas area.
        if (++drawn > area) return;
      }
    }
  },
};
