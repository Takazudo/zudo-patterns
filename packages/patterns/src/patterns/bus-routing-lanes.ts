import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'busCount',
    label: 'Bus Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'laneWidth',
    label: 'Lane Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'jogChance',
    label: 'Jog Chance',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Bus Routing Lanes — parallel signal buses running across the canvas, each
 * occasionally jogging sideways by one lane, like a data bus on a PCB backplane.
 */
// scheme-mode: semantic — bg + bus-lane colors from fg pool
export const busRoutingLanes: PatternGenerator = {
  name: 'bus-routing-lanes',
  displayName: 'Bus Routing Lanes',
  description: 'Parallel signal buses that jog between lanes like a backplane',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const busCount = getParam(options, paramDefs, 'busCount');
    const laneWidth = getParam(options, paramDefs, 'laneWidth');
    const jogChance = getParam(options, paramDefs, 'jogChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const lane = (height / busCount) / granularity;
    const lanes = Math.ceil(height / lane) + 4;
    // Horizontal step granularity for the routing walk.
    const step = lane * 1.5;
    const steps = Math.ceil(width / step) + 4;

    ctx.lineWidth = laneWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let b = -2; b < lanes; b++) {
      const ci = Math.floor(rand() * fgColors.length);
      ctx.strokeStyle = fgColors[ci % fgColors.length];

      let y = b * lane + lane / 2;
      ctx.beginPath();
      ctx.moveTo(-step, y);

      for (let s = -1; s < steps; s++) {
        const x = s * step;
        const jog = rand();
        let ny = y;
        if (jog < jogChance) {
          // Jog up or down by one lane via an L-bend.
          ny = y + (jog < jogChance / 2 ? -lane : lane);
          ctx.lineTo(x + step * 0.5, y);
          ctx.lineTo(x + step * 0.5, ny);
        }
        ctx.lineTo(x + step, ny);
        y = ny;
      }
      ctx.stroke();
    }
  },
};
