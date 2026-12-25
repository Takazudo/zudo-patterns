import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lanes',
    label: 'Bus Lanes',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'trafficCycles',
    label: 'Traffic Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * bus-traffic-lanes — horizontal data-bus lanes carrying convoys of block
 * segments that slide along, alternating direction lane-by-lane like opposing traffic.
 *
 * Motion: each lane's block convoy scrolls by an integer number of block-pitches
 * over the 4s loop (loopPhase), wrapping seamlessly.
 */
// scheme-mode: indexed — lane rails one fg, moving data blocks another
export const busTrafficLanes: PatternGenerator = {
  name: 'bus-traffic-lanes',
  displayName: 'Bus Traffic Lanes',
  description: 'Horizontal data-bus lanes carry convoys of block segments sliding past in alternating directions, like word-packets flowing both ways down a system bus',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const lanes = Math.round(getParam(options, paramDefs, 'lanes'));
    const trafficCycles = Math.round(getParam(options, paramDefs, 'trafficCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const railColor = palette[0];

    const rows = Math.max(3, Math.round(lanes * granularity));
    const laneH = height / rows;
    const blocksPerLane = Math.max(3, Math.round(width / (laneH * 1.6)));
    const pitch = width / blocksPerLane;
    const blockW = pitch * 0.55;
    const blockH = laneH * 0.5;

    const phase = loopPhase(options.timeSec, 4, trafficCycles);
    const frac = phase / (2 * Math.PI);

    for (let row = 0; row < rows + 4; row++) {
      const cy = row * laneH + laneH / 2;
      const dir = row % 2 === 0 ? 1 : -1;
      // rand: fixed per-lane color pick + start jitter.
      const colorIdx = 1 + Math.floor(rand() * (palette.length - 1 || 1));
      const startJitter = rand();
      const blockColor = palette[colorIdx % palette.length];

      // Faint rail.
      ctx.strokeStyle = withAlpha(railColor, 0.3);
      ctx.lineWidth = Math.max(0.5, laneH * 0.06);
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(width, cy);
      ctx.stroke();

      const scroll = (frac + startJitter) * pitch * dir;
      for (let b = -1; b < blocksPerLane + 2; b++) {
        let bx = b * pitch + (scroll % pitch);
        // Keep within visible range with wrap.
        bx = ((bx % width) + width) % width;
        ctx.fillStyle = blockColor;
        ctx.fillRect(bx, cy - blockH / 2, blockW, blockH);
      }
    }
  },
};
