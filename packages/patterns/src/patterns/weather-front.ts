import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellRows',
    label: 'Air-Mass Rows',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'frontTilt',
    label: 'Front Tilt',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam({ label: 'Chart Scale' }),
];

/**
 * weather-front — a synoptic weather chart on which a tilted cold-front boundary
 * marches across the map, the warm air mass ahead of it giving way to the cool
 * air mass behind as the front passes each grid cell.
 *
 * Motion: the front's position is `width * (phase / 2π)`, sweeping one full map
 * width per loop; one whole cycle over 4s keeps frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — warm mass, front line, and cool mass map to distinct fgColors
export const weatherFront: PatternGenerator = {
  name: 'weather-front',
  displayName: 'Weather Front',
  description: 'A synoptic chart where a tilted cold front marches across the map, swapping the warm air mass ahead for the cool mass behind',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cellRows = Math.round(getParam(options, paramDefs, 'cellRows'));
    const frontTilt = Math.round(getParam(options, paramDefs, 'frontTilt'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const warm = palette[0 % palette.length];
    const cool = palette[1 % palette.length];
    const frontColor = palette[2 % palette.length];

    // Travelling front x-position: sweeps exactly one map width per loop, so it
    // is distinct at every loop fraction and seamless (wraps at t=4s).
    const frontX = ((phase / (2 * Math.PI)) * width) % width;
    const tilt = (frontTilt / 4) * 0.6;
    const cellH = height / cellRows;

    for (let y = 0; y < height; y += step) {
      // Slight per-row banding so air masses read as stacked synoptic cells.
      const rowJitter = (Math.floor(y / cellH) % 2) * (cellH * 0.12);
      // The front leans: its local x shifts with vertical position.
      const localFront = frontX - tilt * y - rowJitter;
      const wrapped = ((localFront % width) + width) % width;
      for (let x = 0; x < width; x += step) {
        const d = ((x - wrapped) % width + width) % width;
        // Within a thin band of the front draw the frontal line; otherwise the
        // air mass on whichever side of the boundary the cell sits.
        const frontW = step * 2;
        let color: string;
        if (d < frontW) {
          color = frontColor;
        } else {
          const t = d / width;
          color = lerpColor(cool, warm, t);
        }
        ctx.fillStyle = color;
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
