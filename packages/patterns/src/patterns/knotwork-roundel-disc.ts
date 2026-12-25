import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'discSize',
    label: 'Disc Size',
    min: 60,
    max: 260,
    step: 4,
    defaultValue: 130,
  },
  {
    type: 'slider',
    key: 'loopCount',
    label: 'Loops',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * Knotwork roundel — a grid of circular knotwork discs: rings of interlocking
 * loops radiating around a center, the celtic knotwork roundel motif. An inner
 * counter-rotated ring of loops is drawn on top to fake the over-under weave.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const knotworkRoundelDisc: PatternGenerator = {
  name: 'knotwork-roundel-disc',
  displayName: 'Knotwork Roundel',
  description: 'Grid of circular knotwork discs with interlocking radiating loops',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const discSize = getParam(options, paramDefs, 'discSize') / granularity;
    const loopCount = Math.round(getParam(options, paramDefs, 'loopCount'));
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cols = Math.ceil(width / discSize) + 4;
    const rows = Math.ceil(height / discSize) + 4;
    const R = discSize * 0.4;
    const loopR = R * 0.5;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * discSize + discSize / 2;
        const cy = row * discSize + discSize / 2;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -discSize || cx > width + discSize || cy < -discSize || cy > height + discSize) continue;

        // Outer ring of loops.
        for (let i = 0; i < loopCount; i++) {
          const a = (i / loopCount) * Math.PI * 2;
          const lx = cx + Math.cos(a) * (R - loopR);
          const ly = cy + Math.sin(a) * (R - loopR);
          ctx.strokeStyle = fgColors[(colorBase + i) % fgColors.length];
          ctx.beginPath();
          ctx.arc(lx, ly, loopR, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Inner counter-rotated loops drawn on top fake the over-under crossing.
        for (let i = 0; i < loopCount; i++) {
          const a = ((i + 0.5) / loopCount) * Math.PI * 2;
          const lx = cx + Math.cos(a) * (R - loopR) * 0.6;
          const ly = cy + Math.sin(a) * (R - loopR) * 0.6;
          ctx.strokeStyle = fgColors[(colorBase + i + 2) % fgColors.length];
          ctx.beginPath();
          ctx.arc(lx, ly, loopR * 0.7, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  },
};
