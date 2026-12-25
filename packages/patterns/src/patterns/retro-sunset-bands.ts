import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Sun Bands',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'sunSize',
    label: 'Sun Size',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'gapGrowth',
    label: 'Gap Growth',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Retro sunset bands — the classic 70s/80s sunset: a large circle low on the
 * canvas sliced into horizontal bands that widen toward the bottom, sitting on a
 * graduated sky of stacked color bands. Pure synthwave nostalgia.
 */
// scheme-mode: semantic — sky bands + sun bands from fg pool
export const retroSunsetBands: PatternGenerator = {
  name: 'retro-sunset-bands',
  displayName: 'Retro Sunset Bands',
  description: '70s/80s banded sun over a graduated striped sky',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = Math.round(getParam(options, paramDefs, 'bandCount'));
    const sunSize = getParam(options, paramDefs, 'sunSize');
    const gapGrowth = getParam(options, paramDefs, 'gapGrowth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const skyBands = Math.max(2, Math.round(bandCount * granularity));
    const skyOffset = Math.floor(rand() * fgColors.length);

    // Sky: stacked horizontal color bands.
    for (let i = 0; i < skyBands; i++) {
      ctx.fillStyle = fgColors[(skyOffset + i) % fgColors.length];
      const y0 = (i / skyBands) * height;
      const y1 = ((i + 1) / skyBands) * height;
      ctx.fillRect(0, y0, width, y1 - y0 + 1);
    }

    // Sun: circle centered low, sliced by widening gaps.
    const cx = width / 2;
    const cy = height * 0.62;
    const radius = (Math.min(width, height) / 2) * sunSize / granularity;
    const sunColor = fgColors[(skyOffset + 1) % fgColors.length];
    const sunBands = Math.max(3, Math.round(bandCount * granularity));

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    const jitter = rand();
    ctx.fillStyle = sunColor;
    for (let i = 0; i < sunBands; i++) {
      const t = i / sunBands;
      const bandTop = cy - radius + t * 2 * radius;
      // gap grows toward the bottom of the sun
      const gap = (radius / sunBands) * gapGrowth * (0.2 + t + jitter * 0.1);
      const bandH = (2 * radius) / sunBands - gap;
      if (bandH <= 0) continue;
      ctx.fillRect(cx - radius, bandTop, radius * 2, bandH);
    }
    ctx.restore();
  },
};
